use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("Model ONNX belum dimuat. Letakkan file rmbg-1.4.onnx di: {0}")]
    ModelNotLoaded(String),

    #[error("Field multipart 'image' tidak ditemukan pada request.")]
    MissingImageField,

    #[error("Format gambar tidak valid atau gagal dibaca: {0}")]
    InvalidImage(String),

    #[error("Gagal memproses inferensi AI: {0}")]
    InferenceError(String),

    #[error("Kesalahan internal server: {0}")]
    Internal(String),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = match &self {
            AppError::ModelNotLoaded(_) => StatusCode::SERVICE_UNAVAILABLE,
            AppError::MissingImageField | AppError::InvalidImage(_) => StatusCode::BAD_REQUEST,
            AppError::InferenceError(_) | AppError::Internal(_) => {
                StatusCode::INTERNAL_SERVER_ERROR
            }
        };

        let body = Json(json!({
            "error": self.to_string()
        }));

        (status, body).into_response()
    }
}
