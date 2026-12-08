# BG Remover — Local Rust Studio

Aplikasi web lokal super ringan untuk menghapus background gambar secara otomatis menggunakan **RMBG-1.4 (ONNX)** dan memoles hasilnya (**Restore / Erase Brush**) langsung di browser.

## Fitur Utama
- **100% Lokal & Offline**: Single binary Rust (`axum` + `ort` ONNX Runtime) dengan frontend HTML/CSS/Vanilla JS + Canvas 2D yang di-embed langsung.
- **Mask-Based Touch-Up**:
  - **Restore Brush (`R`)** & **Erase Brush (`E`)** dengan slider **Size** (`[` / `]`) & **Softness/Feather**.
  - **Zoom & Pan** (scroll *zoom-to-cursor*, `Space` + drag, `Fit` / `100%`).
  - **Undo (`Ctrl+Z`) / Redo (`Ctrl+Y`)** & **Reset Mask**.
  - **Preview Latar**: Checkerboard transparan, hitam, putih, atau warna custom.
- **Export Resolusi Asli**: PNG transparan, WebP, atau JPG dengan warna background pilihan.

## Prasyarat & Menjalankan
1. Pastikan file model RMBG-1.4 berada di `models/rmbg-1.4.onnx` (unduh dari HuggingFace `briaai/RMBG-1.4` → `onnx/model.onnx`).
2. Jalankan:
   ```powershell
   cargo run --release -- --port 3000
   ```
   Atau langsung jalankan executable hasil build:
   ```powershell
   .\target\release\bg-remover.exe --port 3000
   ```
3. Buka `http://127.0.0.1:3000` di browser.

## Opsi CLI
- `--host` (default: `127.0.0.1`)
- `--port` (default: `3000`)
- `--model` (default: `models/rmbg-1.4.onnx`)
- `--threads` (default: jumlah CPU threads tersedia)
- `--open` (otomatis membuka browser lokal saat server berjalan)
"# remove-bg" 
