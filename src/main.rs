mod error;
mod inference;
mod routes;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::{
    extract::DefaultBodyLimit,
    routing::{get, post},
    Router,
};
use clap::Parser;
use tokio::net::TcpListener;

use crate::inference::BgRemover;
use crate::routes::{asset_handler, health_handler, index_handler, remove_bg_handler, AppState};

const MAX_UPLOAD_BYTES: usize = 25 * 1024 * 1024; // 25 MB

#[derive(Parser, Debug)]
#[command(name = "bg-remover", about = "Local lightweight background remover web app")]
struct Cli {
    /// Host address to bind
    #[arg(long, env = "BG_HOST", default_value = "127.0.0.1")]
    host: String,

    /// Port to listen on
    #[arg(long, short, env = "BG_PORT", default_value_t = 3000)]
    port: u16,

    /// Path to RMBG-1.4 ONNX model file
    #[arg(long, short, env = "BG_MODEL", default_value = "models/rmbg-1.4.onnx")]
    model: PathBuf,

    /// Number of CPU threads for ONNX Runtime
    #[arg(long, short, env = "BG_THREADS")]
    threads: Option<usize>,

    /// Automatically open the browser after startup
    #[arg(long, default_value_t = false)]
    open: bool,
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    let threads = cli.threads.unwrap_or_else(|| {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
    });

    let model_path_str = cli.model.display().to_string();
    println!("Memuat model ONNX dari '{}' ({} threads)...", model_path_str, threads);

    let remover = match BgRemover::load(&cli.model, threads) {
        Ok(r) => {
            println!("Model RMBG-1.4 siap digunakan.");
            Some(Arc::new(r))
        }
        Err(e) => {
            eprintln!("PERINGATAN: {e}");
            eprintln!("Server tetap berjalan, namun penghapusan background membutuhkan file model ONNX.");
            None
        }
    };

    let state = AppState {
        remover,
        model_path: model_path_str,
        threads,
    };

    let app = Router::new()
        .route("/", get(index_handler))
        .route("/assets/{*path}", get(asset_handler))
        .route("/api/health", get(health_handler))
        .route("/api/remove-bg", post(remove_bg_handler))
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES))
        .with_state(state);

    let addr: SocketAddr = format!("{}:{}", cli.host, cli.port)
        .parse()
        .expect("Host atau port tidak valid");
    let url = format!("http://{addr}");

    let listener = TcpListener::bind(addr)
        .await
        .expect("Gagal bind TCP listener (mungkin port sudah digunakan)");

    println!("BG Remover Studio berjalan di {url}");
    println!("Tekan Ctrl+C untuk menghentikan server.");

    if cli.open {
        open_browser(&url);
    }

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("Server error");
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    println!("\nMenghentikan server BG Remover...");
}

#[cfg(target_os = "windows")]
fn open_browser(url: &str) {
    let _ = std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn();
}

#[cfg(not(target_os = "windows"))]
fn open_browser(url: &str) {
    let _ = std::process::Command::new("xdg-open").arg(url).spawn();
}
