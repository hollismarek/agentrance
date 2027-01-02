use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader, Limits};
use serde::Serialize;
use std::{io::Cursor, path::Path};

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum OpenedFile {
    Text { text: String },
    Raw { text: String },
    Image { source: String },
    Pdf { data: String },
}

fn raster_format(extension: &str) -> Option<ImageFormat> {
    match extension {
        "jpeg" | "jpg" | "jpe" => Some(ImageFormat::Jpeg),
        "bmp" | "dib" => Some(ImageFormat::Bmp),
        "png" => Some(ImageFormat::Png),
        "tif" | "tiff" => Some(ImageFormat::Tiff),
        "ico" => Some(ImageFormat::Ico),
        "gif" => Some(ImageFormat::Gif),
        "webp" => Some(ImageFormat::WebP),
        _ => None,
    }
}

fn raster_preview(bytes: &[u8], format: ImageFormat) -> Option<String> {
    let reader = || ImageReader::with_format(Cursor::new(bytes), format);
    let (width, height) = reader().into_dimensions().ok()?;
    // Bound decoded memory even for small files with very large image dimensions.
    if u64::from(width) * u64::from(height) > 24_000_000 {
        return None;
    }
    let mut reader = reader();
    let mut limits = Limits::default();
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().ok()?;
    let image = if image.width() > 2048 || image.height() > 2048 {
        image.thumbnail(2048, 2048)
    } else {
        image
    };
    let mut output = Cursor::new(Vec::new());
    image.write_to(&mut output, ImageFormat::Png).ok()?;
    Some(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(output.into_inner())
    ))
}

pub fn open_bytes(path: &Path, bytes: Vec<u8>) -> OpenedFile {
    let extension = path
        .extension()
        .and_then(|part| part.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if let Some(format) = raster_format(&extension) {
        return match raster_preview(&bytes, format) {
            Some(source) => OpenedFile::Image { source },
            None => raw(bytes),
        };
    }
    if extension == "pdf" {
        return if bytes[..bytes.len().min(1024)]
            .windows(5)
            .any(|window| window == b"%PDF-")
        {
            OpenedFile::Pdf {
                data: STANDARD.encode(bytes),
            }
        } else {
            raw(bytes)
        };
    }
    match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => OpenedFile::Text { text },
        Ok(text) => raw(text.into_bytes()),
        Err(error) => raw(error.into_bytes()),
    }
}

fn raw(bytes: Vec<u8>) -> OpenedFile {
    OpenedFile::Raw {
        text: String::from_utf8_lossy(&bytes).replace('\0', "␀"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, RgbImage, RgbaImage};

    #[test]
    fn opens_requested_rasters_and_common_web_images_as_read_only_previews() {
        let image = DynamicImage::ImageRgb8(RgbImage::new(32, 32));
        for extension in ["jpg", "bmp", "png", "tiff", "ico", "gif", "webp"] {
            let format = raster_format(extension).unwrap();
            let mut bytes = Cursor::new(Vec::new());
            if format == ImageFormat::Ico {
                DynamicImage::ImageRgba8(RgbaImage::new(32, 32))
                    .write_to(&mut bytes, format)
                    .unwrap();
            } else {
                image.write_to(&mut bytes, format).unwrap();
            }
            let result = open_bytes(
                Path::new(&format!("example.{extension}")),
                bytes.into_inner(),
            );
            assert!(
                matches!(result, OpenedFile::Image { source } if source.starts_with("data:image/png;base64,")),
                "{extension}"
            );
        }
    }

    #[test]
    fn keeps_text_and_svg_source_and_falls_back_for_binary_or_unreadable_previews() {
        let open = |path: &str, bytes: &[u8]| open_bytes(Path::new(path), bytes.to_vec());
        assert_eq!(
            open("file.svg", b"<svg />"),
            OpenedFile::Text {
                text: "<svg />".into()
            }
        );
        assert_eq!(
            open("file.unknown", b"hello"),
            OpenedFile::Text {
                text: "hello".into()
            }
        );
        assert_eq!(
            open("file.unknown", b"hi\0\xff"),
            OpenedFile::Raw {
                text: "hi␀�".into()
            }
        );
        assert!(matches!(
            open("file.pdf", b"%PDF-1.7"),
            OpenedFile::Pdf { .. }
        ));
        assert_eq!(
            open("file.png", b"bad image"),
            OpenedFile::Raw {
                text: "bad image".into()
            }
        );
    }
}
