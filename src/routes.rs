use std::sync::Arc;

use axum::{
    extract::{Multipart, Path, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rust_embed::RustEmbed;
use serde::Serialize;

use crate::error::AppError;
use crate::inference::BgRemover;

#[derive(RustEmbed)]
#[folder = "web/"]
struct WebAssets;

#[derive(Clone)]
pub struct AppState {
    pub remover: Option<Arc<BgRemover>>,
    pub model_path: String,
    pub threads: usize,
}

#[derive(Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub model_loaded: bool,
    pub model_path: String,
    pub threads: usize,
}

pub async fn index_handler() -> Response {
    serve_embedded("index.html")
}

pub async fn asset_handler(Path(path): Path<String>) -> Response {
    let trimmed = path.trim_start_matches('/');
    serve_embedded(trimmed)
}

fn serve_embedded(path: &str) -> Response {
    match WebAssets::get(path) {
        Some(content) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            (
                StatusCode::OK,
                [(header::CONTENT_TYPE, mime.as_ref().to_string())],
                content.data.into_owned(),
            )
                .into_response()
        }
        None => (StatusCode::NOT_FOUND, "Asset not found").into_response(),
    }
}

pub async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        model_loaded: state.remover.is_some(),
        model_path: state.model_path.clone(),
        threads: state.threads,
    })
}

pub async fn remove_bg_handler(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Response, AppError> {
    let remover = state
        .remover
        .clone()
        .ok_or_else(|| AppError::ModelNotLoaded(state.model_path.clone()))?;

    let mut image_bytes: Option<Vec<u8>> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::InvalidImage(format!("Gagal membaca multipart upload: {e}")))?
    {
        if field.name() == Some("image") {
            let data = field
                .bytes()
                .await
                .map_err(|e| AppError::InvalidImage(format!("Gagal membaca file gambar: {e}")))?;
            image_bytes = Some(data.to_vec());
            break;
        }
    }

    let bytes = image_bytes.ok_or(AppError::MissingImageField)?;
    if bytes.is_empty() {
        return Err(AppError::InvalidImage("File gambar kosong.".to_string()));
    }

    let (mask_png, elapsed_ms) =
        tokio::task::spawn_blocking(move || remover.remove_background_mask(&bytes))
            .await
            .map_err(|e| AppError::Internal(format!("Task inferensi dibatalkan: {e}")))??;

    let mut response = (
        StatusCode::OK,
        [(header::CONTENT_TYPE, HeaderValue::from_static("image/png"))],
        mask_png,
    )
        .into_response();

    if let Ok(val) = HeaderValue::from_str(&elapsed_ms.to_string()) {
        response.headers_mut().insert("X-Inference-Ms", val);
    }

    Ok(response)
}
