use std::io::Cursor;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

use fast_image_resize::images::Image;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::{ColorType, GrayImage, ImageEncoder, RgbImage};
use ndarray::Array4;
use ort::session::Session;
use ort::value::Tensor;

use crate::error::AppError;

pub const MODEL_INPUT_SIZE: u32 = 1024;

pub struct BgRemover {
    session: Mutex<Session>,
    input_name: String,
    output_name: String,
}

impl BgRemover {
    pub fn load<P: AsRef<Path>>(model_path: P, threads: usize) -> Result<Self, AppError> {
        let path = model_path.as_ref();
        if !path.exists() {
            return Err(AppError::ModelNotLoaded(path.display().to_string()));
        }

        let env = init_ort_environment()?;

        let session = Session::builder(&env)
            .map_err(|e| AppError::InferenceError(format!("Gagal membuat Session builder: {e}")))?
            .with_intra_threads(threads.max(1))
            .map_err(|e| AppError::InferenceError(format!("Gagal set jumlah thread: {e}")))?
            .commit_from_file(path)
            .map_err(|e| AppError::InferenceError(format!("Gagal memuat model ONNX: {e}")))?;

        let input_name = session
            .inputs()
            .first()
            .map(|i| i.name().to_string())
            .unwrap_or_else(|| "input".to_string());
        let output_name = session
            .outputs()
            .first()
            .map(|o| o.name().to_string())
            .unwrap_or_else(|| "output".to_string());

        Ok(Self {
            session: Mutex::new(session),
            input_name,
            output_name,
        })
    }

    pub fn remove_background_mask(&self, image_bytes: &[u8]) -> Result<(Vec<u8>, u128), AppError> {
        let start = Instant::now();

        let dyn_img = image::load_from_memory(image_bytes)
            .map_err(|e| AppError::InvalidImage(e.to_string()))?;
        let rgb = dyn_img.to_rgb8();
        let (orig_w, orig_h) = rgb.dimensions();
        if orig_w == 0 || orig_h == 0 {
            return Err(AppError::InvalidImage("Dimensi gambar kosong.".to_string()));
        }

        // 1. Resize input RGB ke 1024x1024 menggunakan fast_image_resize
        let resized_rgb = resize_rgb(&rgb, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE)?;

        // 2. Preprocess ke NCHW tensor [1, 3, 1024, 1024]
        let input_array = preprocess_rgb_to_nchw(&resized_rgb);
        let input_tensor = Tensor::from_array(input_array)
            .map_err(|e| AppError::InferenceError(format!("Gagal membuat input tensor: {e}")))?;

        // 3. Jalankan inferensi ONNX
        let mask_1024 = {
            let mut session = self
                .session
                .lock()
                .map_err(|_| AppError::Internal("Session mutex poisoned".to_string()))?;

            let outputs = session
                .run(ort::inputs![self.input_name.as_str() => input_tensor])
                .map_err(|e| AppError::InferenceError(format!("Inferensi gagal: {e}")))?;

            let output_val = outputs
                .get(self.output_name.as_str())
                .ok_or_else(|| {
                    AppError::InferenceError(format!(
                        "Output node '{}' tidak ditemukan pada model",
                        self.output_name
                    ))
                })?;

            let (_shape, raw_data) = output_val.try_extract_tensor::<f32>().map_err(|e| {
                AppError::InferenceError(format!("Gagal mengekstrak output tensor f32: {e}"))
            })?;

            let expected = (MODEL_INPUT_SIZE * MODEL_INPUT_SIZE) as usize;
            if raw_data.len() < expected {
                return Err(AppError::InferenceError(format!(
                    "Ukuran output tensor tidak sesuai: didapat {}, diharapkan minimal {}",
                    raw_data.len(),
                    expected
                )));
            }

            postprocess_mask_to_luma(&raw_data[..expected], MODEL_INPUT_SIZE, MODEL_INPUT_SIZE)
        };

        // 4. Resize mask kembali ke dimensi asli gambar
        let full_mask = resize_luma(&mask_1024, orig_w, orig_h)?;

        // 5. Encode sebagai PNG 8-bit Grayscale
        let mut png_bytes = Vec::with_capacity((orig_w * orig_h / 4) as usize);
        {
            let cursor = Cursor::new(&mut png_bytes);
            let encoder = image::codecs::png::PngEncoder::new(cursor);
            encoder
                .write_image(full_mask.as_raw(), orig_w, orig_h, ColorType::L8.into())
                .map_err(|e| AppError::Internal(format!("Gagal encode mask PNG: {e}")))?;
        }

        let elapsed_ms = start.elapsed().as_millis();
        Ok((png_bytes, elapsed_ms))
    }
}

fn init_ort_environment() -> Result<ort::environment::Environment, AppError> {
    let mut candidates = Vec::new();
    if let Ok(env_path) = std::env::var("ORT_DYLIB_PATH") {
        if !env_path.trim().is_empty() {
            candidates.push(std::path::PathBuf::from(env_path));
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            candidates.push(dir.join("onnxruntime.dll"));
        }
    }
    candidates.push(std::path::PathBuf::from("onnxruntime.dll"));

    for candidate in candidates {
        if candidate.exists() {
            return ort::init_from(&candidate)
                .map_err(|e| {
                    AppError::InferenceError(format!(
                        "Gagal memuat library ONNX Runtime '{}': {e}",
                        candidate.display()
                    ))
                })?
                .build()
                .map_err(|e| {
                    AppError::InferenceError(format!("Gagal inisialisasi ORT Environment: {e}"))
                });
        }
    }

    ort::init()
        .build()
        .map_err(|e| AppError::InferenceError(format!("Gagal inisialisasi ORT Environment: {e}")))
}

fn resize_rgb(src: &RgbImage, dst_w: u32, dst_h: u32) -> Result<RgbImage, AppError> {
    let (src_w, src_h) = src.dimensions();
    if src_w == dst_w && src_h == dst_h {
        return Ok(src.clone());
    }

    let src_view = Image::from_vec_u8(src_w, src_h, src.as_raw().clone(), PixelType::U8x3)
        .map_err(|e| AppError::Internal(format!("Gagal membuat src RGB view: {e}")))?;
    let mut dst_view = Image::new(dst_w, dst_h, PixelType::U8x3);

    let mut resizer = Resizer::new();
    let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Bilinear));
    resizer
        .resize(&src_view, &mut dst_view, &options)
        .map_err(|e| AppError::Internal(format!("Gagal resize input RGB: {e}")))?;

    RgbImage::from_raw(dst_w, dst_h, dst_view.into_vec())
        .ok_or_else(|| AppError::Internal("Gagal membangun RgbImage hasil resize".to_string()))
}

fn resize_luma(src: &GrayImage, dst_w: u32, dst_h: u32) -> Result<GrayImage, AppError> {
    let (src_w, src_h) = src.dimensions();
    if src_w == dst_w && src_h == dst_h {
        return Ok(src.clone());
    }

    let src_view = Image::from_vec_u8(src_w, src_h, src.as_raw().clone(), PixelType::U8)
        .map_err(|e| AppError::Internal(format!("Gagal membuat src Luma view: {e}")))?;
    let mut dst_view = Image::new(dst_w, dst_h, PixelType::U8);

    let mut resizer = Resizer::new();
    let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Bilinear));
    resizer
        .resize(&src_view, &mut dst_view, &options)
        .map_err(|e| AppError::Internal(format!("Gagal resize mask Luma: {e}")))?;

    GrayImage::from_raw(dst_w, dst_h, dst_view.into_vec())
        .ok_or_else(|| AppError::Internal("Gagal membangun GrayImage hasil resize".to_string()))
}

/// Konversi RgbImage ke NCHW tensor `[1, 3, H, W]` dengan normalisasi RMBG-1.4: `(pixel / 255.0) - 0.5`.
pub fn preprocess_rgb_to_nchw(rgb: &RgbImage) -> Array4<f32> {
    let (w, h) = rgb.dimensions();
    let w_usize = w as usize;
    let h_usize = h as usize;
    let plane_size = w_usize * h_usize;
    let raw = rgb.as_raw();

    let mut data = vec![0.0_f32; 3 * plane_size];
    let (r_plane, rest) = data.split_at_mut(plane_size);
    let (g_plane, b_plane) = rest.split_at_mut(plane_size);

    for (idx, chunk) in raw.chunks_exact(3).enumerate() {
        r_plane[idx] = (chunk[0] as f32 / 255.0) - 0.5;
        g_plane[idx] = (chunk[1] as f32 / 255.0) - 0.5;
        b_plane[idx] = (chunk[2] as f32 / 255.0) - 0.5;
    }

    Array4::from_shape_vec((1, 3, h_usize, w_usize), data)
        .expect("Ukuran buffer NCHW selalu cocok dengan dimensi gambar")
}

/// Normalisasi min-max output float ke mask 8-bit grayscale `[0..255]`.
pub fn postprocess_mask_to_luma(raw: &[f32], w: u32, h: u32) -> GrayImage {
    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;

    for &v in raw {
        if v.is_finite() {
            if v < min_val {
                min_val = v;
            }
            if v > max_val {
                max_val = v;
            }
        }
    }

    let range = max_val - min_val;
    let mut out = Vec::with_capacity((w * h) as usize);

    if !range.is_finite() || range <= 1e-8 {
        let fill = if max_val.is_finite() && max_val > 0.5 {
            255u8
        } else {
            0u8
        };
        out.resize((w * h) as usize, fill);
    } else {
        for &v in raw {
            let norm = if v.is_finite() {
                ((v - min_val) / range).clamp(0.0, 1.0)
            } else {
                0.0
            };
            out.push((norm * 255.0).round() as u8);
        }
    }

    GrayImage::from_raw(w, h, out).expect("Ukuran buffer mask selalu cocok dengan dimensi")
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn test_preprocess_rgb_to_nchw_range_and_layout() {
        let mut img = RgbImage::new(2, 2);
        img.put_pixel(0, 0, Rgb([0, 128, 255]));
        img.put_pixel(1, 0, Rgb([255, 0, 128]));
        img.put_pixel(0, 1, Rgb([128, 255, 0]));
        img.put_pixel(1, 1, Rgb([0, 0, 0]));

        let tensor = preprocess_rgb_to_nchw(&img);
        assert_eq!(tensor.shape(), &[1, 3, 2, 2]);
        assert!((tensor[[0, 0, 0, 0]] - (-0.5)).abs() < 1e-5);
        assert!((tensor[[0, 2, 0, 0]] - 0.5).abs() < 1e-5);
        assert!((tensor[[0, 0, 0, 1]] - 0.5).abs() < 1e-5);
    }

    #[test]
    fn test_postprocess_mask_to_luma_minmax() {
        let raw = vec![-2.0_f32, 0.0, 1.0, 2.0];
        let mask = postprocess_mask_to_luma(&raw, 2, 2);
        assert_eq!(mask.get_pixel(0, 0)[0], 0);
        assert_eq!(mask.get_pixel(1, 0)[0], 128);
        assert_eq!(mask.get_pixel(0, 1)[0], 191);
        assert_eq!(mask.get_pixel(1, 1)[0], 255);
    }

    #[test]
    fn test_postprocess_mask_constant_values() {
        let zeros = vec![0.0_f32; 4];
        let mask_zero = postprocess_mask_to_luma(&zeros, 2, 2);
        assert!(mask_zero.as_raw().iter().all(|&p| p == 0));

        let ones = vec![1.0_f32; 4];
        let mask_one = postprocess_mask_to_luma(&ones, 2, 2);
        assert!(mask_one.as_raw().iter().all(|&p| p == 255));
    }
}
