# Blueprint & Prompt Spesifikasi: Website Lokal Penghapus Background Berbasis Rust

> Dokumen ini adalah spesifikasi lengkap untuk membangun aplikasi web lokal penghapus background gambar (**Background Remover**) dengan **Rust** sebagai backend + embedded static server dan **HTML/CSS/Vanilla JS + HTML5 Canvas 2D** sebagai editor pemolesan (*touch-up*).

---

## 1. Ringkasan & Tujuan Proyek

Bangun aplikasi web lokal (`http://127.0.0.1:3000`) yang berjalan **100% lokal / offline** setelah model AI diunduh satu kali. Fokus utama aplikasi:

1. **Menghapus background gambar secara otomatis** agar fokus ke objek utama menggunakan model AI lokal **RMBG-1.4 (ONNX)**.
2. **Memoles hasil potongan (*touch-up*) secara presisi** di browser — terutama mengembalikan bagian objek yang ikut terhapus (**Restore Brush**) dan menghapus sisa background yang tertinggal (**Erase Brush**).
3. **Seringan mungkin saat dijalankan**:
   - Satu binary Rust tunggal (*single executable*) dengan seluruh aset frontend (HTML/CSS/JS) di-embed langsung ke dalam binary.
   - Tanpa Node.js, tanpa Electron, tanpa bundler, dan tanpa framework frontend berat.
   - Konsumsi RAM idle minimal, startup instan, dan respons brush mulus (60fps) di HTML5 Canvas 2D.

---

## 2. Arsitektur Sistem & Alur Data

Aplikasi menggunakan pendekatan **Mask-Based Editing** agar kualitas gambar asli tidak pernah turun saat dipoles ulang:

```mermaid
flowchart LR
    U["Browser (HTML/CSS/Vanilla JS + Canvas 2D)"] -->|"1. POST /api/remove-bg (multipart image)"| S["Rust Axum Server (Single Binary)"]
    S -->|"2. Decode & Resize 1024x1024 (image + fast_image_resize)"| P["Preprocessing Tensor (ndarray)"]
    P -->|"3. Inferensi Lokal (ort / ONNX Runtime)"| M["Model RMBG-1.4 (rmbg-1.4.onnx)"]
    M -->|"4. Normalisasi Mask 0..255 & Resize ke dimensi asli"| R["Postprocessing"]
    R -->|"5. Return Alpha Mask PNG (8-bit Grayscale)"| U
    U -->|"6. Compositing + Brush Restore/Erase + Zoom/Pan + Undo/Redo"| Out["Client-side Export (PNG / WebP / JPG)"]
```

### Mengapa Backend Mengembalikan Alpha Mask (Bukan Gambar Terpotong)?
Di browser, editor menyimpan layer terpisah di memori canvas:
- `originalCanvas`: gambar asli resolusi penuh (tidak pernah diubah).
- `maskCanvas`: *alpha mask* resolusi penuh (pixel putih / alpha penuh = **tampilkan objek**, pixel transparan/hitam = **sembunyikan background**).
- `compositeCanvas`: hasil gabungan `originalCanvas` + `maskCanvas` menggunakan operasi Canvas `globalCompositeOperation = 'destination-in'` (atau `source-in`).
- `viewportCanvas`: kanvas tampilan yang merender latar preview (checkerboard transparan / warna solid) + `compositeCanvas` dengan transformasi **Zoom & Pan**.

Keuntungan:
- **Restore Brush** selalu mengembalikan piksel gambar asli **100% tajam tanpa artefak**.
- **Undo/Redo** hanya perlu menyimpan snapshot `maskCanvas`, jauh lebih hemat memori.
- **Export** (PNG, WebP, JPG + warna background) dilakukan langsung di browser tanpa request ulang ke server.

---

## 3. Tech Stack & Dependensi

### Backend (Rust)
- **Web Framework**: `axum` (dengan feature `multipart`) + `tokio` (feature minimal: `rt-multi-thread`, `macros`, `net`, `signal`).
- **Middleware**: `tower-http` (`limit` untuk batas ukuran upload yang aman, mis. 25 MB, dan `trace` opsional).
- **Embedded Frontend**: `rust-embed` (atau `include_str!` / `include_bytes!`) agar `web/index.html`, `web/styles.css`, dan `web/app.js` masuk ke dalam binary saat kompilasi.
- **AI Inference**: `ort` (ONNX Runtime bindings for Rust) + `ndarray` untuk manipulasi tensor.
- **Image Processing**: `image` (decode PNG/JPG/WebP & encode PNG grayscale) + `fast_image_resize` (resize cepat berbasis SIMD).
- **CLI / Konfigurasi**: `clap` (derive) atau environment variable untuk:
  - `--host` (default: `127.0.0.1`)
  - `--port` (default: `3000`)
  - `--model` (default: `models/rmbg-1.4.onnx`)
  - `--threads` (default: jumlah physical CPU cores, bisa diturunkan agar lebih ringan)
  - `--open` (opsional: otomatis membuka browser ke URL lokal saat server siap)

### Frontend (Embedded Static Assets)
- **HTML5**, **CSS3** (desain bersih & modern ala studio foto, dark mode default agar tepi objek & transparansi mudah terlihat), dan **Vanilla JavaScript (ES Modules)**.
- **HTML5 Canvas 2D API** untuk seluruh rendering, brush, zoom/pan, dan export.
- **Zero external CDN / zero runtime internet dependency** (tidak memuat font/script dari internet agar benar-benar 100% offline).

---

## 4. Pipeline Inferensi AI (RMBG-1.4 ONNX)

Backend memuat sesi ONNX **satu kali saat startup** (dibungkus `Arc` / `Mutex` atau thread-safe session dari `ort`) agar tidak terjadi reload model setiap request.

### Spesifikasi Tensor RMBG-1.4
1. **Input Image**:
   - Decode bytes upload ke format RGB8 (`DynamicImage::to_rgb8()`).
   - Catat dimensi asli `(orig_w, orig_h)`.
   - Resize ke `1024 x 1024` (bilinear/catmull-rom via `fast_image_resize`).
2. **Preprocessing**:
   - Konversi ke tensor `f32` dengan shape `[1, 3, 1024, 1024]` (NCHW: Batch, Channel R/G/B, Height, Width).
   - Normalisasi setiap channel:
     ```text
     val = (pixel_u8 as f32 / 255.0) - 0.5
     ```
     *(mean = `[0.5, 0.5, 0.5]`, std = `[1.0, 1.0, 1.0]` sesuai spesifikasi `briaai/RMBG-1.4`)*.
3. **Inference**:
   - Jalankan model ONNX (`session.run(...)`) di thread blocking (`tokio::task::spawn_blocking`) agar async runtime Axum tetap responsif.
   - Ambil output tensor pertama (shape `[1, 1, 1024, 1024]`).
4. **Postprocessing**:
   - Lakukan min-max normalization pada output float ke rentang `[0.0, 1.0]`:
     ```text
     norm = (v - min) / (max - min + 1e-8)
     alpha_u8 = (norm.clamp(0.0, 1.0) * 255.0).round() as u8
     ```
   - Resize mask `1024 x 1024` kembali ke dimensi asli `(orig_w, orig_h)` menggunakan interpolasi halus (bilinear/lanczos).
   - Encode sebagai **PNG 8-bit Grayscale (`Luma8`)** dan kirim sebagai response body.

> **Catatan Graceful Handling**: Jika file `models/rmbg-1.4.onnx` belum ada saat server dijalankan, server tetap harus bisa hidup atau menampilkan pesan error yang sangat jelas (baik di terminal maupun di UI melalui `/api/health`) tentang cara meletakkan file modelnya.

---

## 5. Kontrak REST API

| Method | Endpoint | Deskripsi |
| :--- | :--- | :--- |
| `GET` | `/` | Menyajikan `index.html` dari aset embedded. |
| `GET` | `/assets/*path` | Menyajikan `styles.css`, `app.js` dengan `Content-Type` yang tepat. |
| `GET` | `/api/health` | Mengembalikan JSON `{ "status": "ok", "model_loaded": true, "model_path": "...", "threads": 4 }`. |
| `POST` | `/api/remove-bg` | Menerima `multipart/form-data` dengan field `image` (PNG/JPG/WebP, maks 25 MB). Mengembalikan `200 OK` dengan `Content-Type: image/png` (alpha mask grayscale berdimensi sama dengan gambar asli) dan header `X-Inference-Ms: <durasi_ms>`. |

Penanganan error API harus konsisten dalam format JSON `{ "error": "pesan error yang jelas" }` dengan HTTP status code yang sesuai (`400`, `413`, `500`, `503`).

---

## 6. Spesifikasi Fitur Editor Pemolesan (Frontend)

### A. Input Gambar
- Area **Drag & Drop** + tombol **Pilih Gambar** (`PNG`, `JPG`, `JPEG`, `WebP`).
- Dukungan **Paste dari Clipboard (`Ctrl+V`)** untuk alur kerja super cepat.
- Indikator loading saat inferensi berjalan + info durasi proses (ms) dan resolusi gambar.

### B. Brush Restore & Erase (Touch-Up)
- **Mode Tool**:
  - `Restore` (shortcut `R`): Melukis ke `maskCanvas` untuk **mengembalikan** bagian objek yang ikut terhapus.
  - `Erase` (shortcut `E`): Melukis ke `maskCanvas` untuk **menghapus** sisa background yang tertinggal.
  - `Pan / Hand` (shortcut `H` atau tahan `Space` saat mode apapun): Menggeser canvas.
- **Kontrol Brush**:
  - **Brush Size**: Slider `1px – 200px` (dalam koordinat gambar) + shortcut `[` (perkecil) dan `]` (perbesar).
  - **Softness / Feather**: Slider `0% – 100%`.
    - `0%`: tepi keras/tajam.
    - `>0%`: gunakan `createRadialGradient` pada stamp brush agar transisi tepi halus dan menyatu alami.
  - **Interpolasi Stroke**: Saat mouse digerakkan cepat, gambar stamp brush secara kontinu di sepanjang garis dari titik `(x0, y0)` ke `(x1, y1)` agar stroke tidak putus-putus.
  - **Kursor Brush Dinamis**: Lingkaran preview di atas canvas yang ukurannya selalu akurat mengikuti `brushSize * zoomLevel` dan warna border berbeda antara Restore (mis. hijau) dan Erase (mis. merah).

### C. Navigasi Canvas (Zoom & Pan)
- **Scroll Wheel**: Zoom in/out berpusat pada posisi kursor mouse (*zoom-to-cursor*).
- **Tombol Cepat**: Zoom In (`+`), Zoom Out (`-`), Fit to Screen (`0`), dan `100%` (`1`).
- **Pan**: Tahan `Space` + drag, middle-click drag, atau aktifkan Hand tool.
- **Preview Latar**: Toggle latar canvas antara **Checkerboard Transparan** (default), **Hitam**, **Putih**, atau **Warna Custom** untuk memudahkan pengecekan sisa halo/tepi background.

### D. Riwayat (Undo / Redo)
- Setiap selesai 1 stroke brush (`pointerup`), simpan snapshot `maskCanvas` ke stack Undo.
- Batasi kapasitas history (mis. maksimal **25 langkah**) agar penggunaan RAM browser tetap rendah untuk gambar resolusi tinggi.
- Tombol UI + shortcut `Ctrl+Z` (Undo) dan `Ctrl+Y` / `Ctrl+Shift+Z` (Redo).
- Tombol **Reset Mask** untuk kembali ke hasil awal AI tanpa perlu inferensi ulang.

### E. Export Gambar
Panel/modal Export menyediakan:
1. **Format**:
   - **PNG** (transparan penuh, lossless).
   - **WebP** (transparan, dengan slider kualitas `1%–100%`, default `92%`).
   - **JPG** (solid background, dengan slider kualitas `1%–100%`, default `92%`, + **Color Picker** & preset warna cepat: Putih `#FFFFFF`, Hitam `#000000`, Merah Pas Foto `#D91E18`, Biru Pas Foto `#1E56A0`).
2. **Proses Export**:
   - Render hasil akhir pada offscreen canvas dengan resolusi asli penuh (`orig_w x orig_h`), isi background solid jika JPG, gambar `compositeCanvas`, lalu unduh via `canvas.toBlob(...)` dengan nama `<nama-file-asli>-nobg.<ext>`.

---

## 7. Struktur Direktori Proyek

```text
E:\rasyid\bg\
├── Cargo.toml               # Konfigurasi crate & optimasi release profile
├── .gitignore               # Abaikan /target dan /models/*.onnx
├── prompt.md                # Dokumen spesifikasi ini
├── README.md                # Panduan singkat setup, unduh model, dan cara pakai
├── models/                  # Folder penyimpanan model ONNX lokal
│   └── .gitkeep
├── src/
│   ├── main.rs              # Entrypoint, CLI args, inisialisasi model & server Axum
│   ├── inference.rs         # RMBG-1.4 ONNX loader, preprocess, run, postprocess mask
│   ├── routes.rs            # Endpoint /api/health, /api/remove-bg, static asset handler
│   └── error.rs             # Enum error aplikasi & konversi ke HTTP JSON response
└── web/                     # Aset frontend yang di-embed ke dalam binary
    ├── index.html           # Struktur UI studio editor
    ├── styles.css           # Styling ringan, responsif, dark theme
    └── app.js               # State manager, upload/paste, Canvas 2D engine, export
```

---

## 8. Optimasi Ringan & Prasyarat Setup (Windows)

### Optimasi Binary Rust (`Cargo.toml`)
Tambahkan profil release berikut agar binary sekecil dan secepat mungkin:
```toml
[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
strip = true
```

### Prasyarat Lingkungan (Windows)
1. **Rust Toolchain**: Instal via [rustup.rs](https://rustup.rs/) (beserta Visual Studio C++ Build Tools jika belum ada). Pastikan `rustc --version` dan `cargo --version` berjalan di PowerShell.
2. **Model RMBG-1.4 (ONNX)**:
   - Unduh file model dari HuggingFace `briaai/RMBG-1.4`:
     - `onnx/model.onnx` (~176 MB, akurasi penuh — disarankan), atau
     - `onnx/model_quantized.onnx` (~44 MB, lebih ringan di RAM/disk).
   - Simpan sebagai `models/rmbg-1.4.onnx` (atau arahkan via argumen `--model <path>`).
3. **Menjalankan Aplikasi**:
   ```powershell
   cargo run --release -- --port 3000
   ```
   Lalu buka `http://127.0.0.1:3000` di browser.

---

## 9. Kriteria Selesai (Acceptance Criteria) & Verifikasi

Implementasi dianggap selesai apabila memenuhi seluruh poin berikut:
- [ ] `cargo check` dan `cargo build --release` berhasil tanpa error maupun warning penting.
- [ ] Binary release dapat dijalankan secara lokal tanpa dependensi Node.js maupun koneksi internet.
- [ ] Upload gambar (drag-drop, file picker, `Ctrl+V`) berhasil memanggil `/api/remove-bg` dan menampilkan objek dengan background terhapus.
- [ ] **Restore Brush** mengembalikan piksel asli yang ikut terhapus dengan dukungan pengaturan **Size** & **Softness/Feather**.
- [ ] **Erase Brush** menghapus sisa background secara halus tanpa patah-patah saat drag cepat.
- [ ] **Zoom & Pan** (scroll zoom-to-cursor, `Space`+drag, Fit/100%) bekerja akurat bersama posisi kursor brush.
- [ ] **Undo & Redo** (`Ctrl+Z`, `Ctrl+Y`) bekerja stabil dengan batas memori aman.
- [ ] **Export** menghasilkan file valid beresolusi asli untuk **PNG transparan**, **WebP**, dan **JPG dengan warna background custom**.
- [ ] Unit test dasar tersedia untuk utilitas normalisasi/postprocessing mask di `src/inference.rs` (`cargo test` lulus).
