//! Local screenshot downsampling to meet tinybots v7 §6.5 limits:
//! long edge <= 1600 px and encoded payload <= 1 MiB.

use std::fmt;
use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{GenericImageView, ImageFormat};

pub const MAX_LONG_EDGE_PX: u32 = 1600;
pub const MAX_FRAME_BYTES: usize = 1024 * 1024; // 1 MiB

#[derive(Debug)]
pub enum DownsampleError {
    Decode(image::ImageError),
    Encode(image::ImageError),
    TooLarge {
        max_bytes: usize,
        actual_bytes: usize,
    },
}

impl fmt::Display for DownsampleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Decode(err) => write!(f, "failed to decode image: {err}"),
            Self::Encode(err) => write!(f, "failed to encode image: {err}"),
            Self::TooLarge {
                max_bytes,
                actual_bytes,
            } => write!(
                f,
                "encoded image still exceeds {max_bytes} bytes after quality reduction (final={actual_bytes})"
            ),
        }
    }
}

impl std::error::Error for DownsampleError {}

impl From<image::ImageError> for DownsampleError {
    fn from(err: image::ImageError) -> Self {
        Self::Decode(err)
    }
}

#[derive(Debug, Clone)]
pub struct DownsampledImage {
    pub orig_width: u32,
    pub orig_height: u32,
    pub orig_bytes: usize,
    pub width: u32,
    pub height: u32,
    pub mime_type: String,
    pub bytes: Vec<u8>,
    pub jpeg_quality: Option<u8>,
}

/// Downsample an encoded PNG/JPEG screenshot to fit `<= max_long_edge` px on the
/// long edge and `<= max_bytes` bytes.
pub fn downsample_screenshot(
    raw_bytes: &[u8],
    max_long_edge: u32,
    max_bytes: usize,
) -> Result<DownsampledImage, DownsampleError> {
    let img = image::load_from_memory(raw_bytes)?;
    let (orig_width, orig_height) = img.dimensions();
    let long_edge = orig_width.max(orig_height);

    // Fast path: already within both dimension and size budgets.
    if long_edge <= max_long_edge && raw_bytes.len() <= max_bytes {
        let format = image::guess_format(raw_bytes).unwrap_or(ImageFormat::Png);
        let mime_type = match format {
            ImageFormat::Jpeg => "image/jpeg",
            _ => "image/png",
        };
        return Ok(DownsampledImage {
            orig_width,
            orig_height,
            orig_bytes: raw_bytes.len(),
            width: orig_width,
            height: orig_height,
            mime_type: mime_type.into(),
            bytes: raw_bytes.to_vec(),
            jpeg_quality: None,
        });
    }

    let resized = if long_edge > max_long_edge {
        img.resize(max_long_edge, max_long_edge, FilterType::Lanczos3)
    } else {
        img
    };
    let (width, height) = resized.dimensions();

    // Try lossless PNG first if it fits within the 1 MiB budget.
    let mut png_buf = Cursor::new(Vec::new());
    resized
        .write_to(&mut png_buf, ImageFormat::Png)
        .map_err(DownsampleError::Encode)?;
    let png_bytes = png_buf.into_inner();
    if png_bytes.len() <= max_bytes {
        return Ok(DownsampledImage {
            orig_width,
            orig_height,
            orig_bytes: raw_bytes.len(),
            width,
            height,
            mime_type: "image/png".into(),
            bytes: png_bytes,
            jpeg_quality: None,
        });
    }

    // Fall back to JPEG with progressive quality steps until <= max_bytes.
    let rgb = resized.to_rgb8();
    let mut last_len = png_bytes.len();
    for quality in [88u8, 80, 72, 62, 50, 40] {
        let mut jpeg_buf = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut jpeg_buf, quality);
        encoder
            .encode_image(&rgb)
            .map_err(DownsampleError::Encode)?;
        last_len = jpeg_buf.len();
        if last_len <= max_bytes {
            return Ok(DownsampledImage {
                orig_width,
                orig_height,
                orig_bytes: raw_bytes.len(),
                width,
                height,
                mime_type: "image/jpeg".into(),
                bytes: jpeg_buf,
                jpeg_quality: Some(quality),
            });
        }
    }

    Err(DownsampleError::TooLarge {
        max_bytes,
        actual_bytes: last_len,
    })
}
