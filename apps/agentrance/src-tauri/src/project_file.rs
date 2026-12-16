use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader, Limits};
use serde::Serialize;
use std::{
    fs,
    io::{Cursor, Read},
    path::{Component, Path, PathBuf},
};

pub(crate) const MAX_TEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_IMAGE_DIMENSION: u32 = 4096;
const PREVIEW_DIMENSION: u32 = 1600;

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ProjectFile {
    Text { text: String },
    Image { src: String },
}

enum ImageKind {
    Raster(ImageFormat),
    Icns,
    Svg,
}

impl ImageKind {
    fn from_path(file: &Path) -> Option<Self> {
        let ext = file.extension()?.to_str()?.to_ascii_lowercase();
        Some(Self::Raster(match ext.as_str() {
            "png" => ImageFormat::Png,
            "jpg" | "jpeg" => ImageFormat::Jpeg,
            "gif" => ImageFormat::Gif,
            "webp" => ImageFormat::WebP,
            "ico" => ImageFormat::Ico,
            "icns" => return Some(Self::Icns),
            "svg" => return Some(Self::Svg),
            _ => return None,
        }))
    }
}

pub(crate) fn previews_as_image(path: &Path) -> bool {
    ImageKind::from_path(path).is_some()
}

pub(crate) fn project_path(project: &str, relative: &str) -> Result<(PathBuf, PathBuf), String> {
    let relative = Path::new(relative);
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Choose a path inside the project.".into());
    }
    let root = PathBuf::from(crate::platform::project_directory(Path::new(project))?);
    let path = dunce::canonicalize(root.join(relative))
        .map_err(|error| format!("Could not locate the project path: {error}"))?;
    if !path.starts_with(&root) {
        return Err("The path points outside the project.".into());
    }
    Ok((root, path))
}

fn working_file(project: &str, file: &str) -> Result<(PathBuf, fs::Metadata), String> {
    if file.is_empty() {
        return Err("Choose a file inside the project.".into());
    }
    let (_, path) = project_path(project, file)?;
    let metadata = fs::metadata(&path)
        .map_err(|error| format!("Could not inspect the working file: {error}"))?;
    if !metadata.is_file() {
        return Err("The selected path is not a regular file.".into());
    }
    Ok((path, metadata))
}

fn icns_png(bytes: &[u8]) -> Result<&[u8], String> {
    let invalid = || "The ICNS icon is invalid or has no PNG representation.".to_string();
    if bytes.get(..4) != Some(b"icns")
        || bytes
            .get(4..8)
            .map(|size| u32::from_be_bytes(size.try_into().unwrap()) as usize)
            != Some(bytes.len())
    {
        return Err(invalid());
    }
    let mut remaining = &bytes[8..];
    let mut largest = None;
    while !remaining.is_empty() {
        let header = remaining.get(..8).ok_or_else(invalid)?;
        let size = u32::from_be_bytes(header[4..8].try_into().unwrap()) as usize;
        let payload = remaining.get(8..size).ok_or_else(invalid)?;
        if payload.starts_with(b"\x89PNG\r\n\x1a\n") {
            let reader = ImageReader::with_format(Cursor::new(payload), ImageFormat::Png);
            if let Ok((width, height)) = reader.into_dimensions() {
                let area = u64::from(width) * u64::from(height);
                if width <= MAX_IMAGE_DIMENSION
                    && height <= MAX_IMAGE_DIMENSION
                    && largest.is_none_or(|(previous, _)| area > previous)
                {
                    largest = Some((area, payload));
                }
            }
        }
        remaining = &remaining[size..];
    }
    largest.map(|(_, payload)| payload).ok_or_else(invalid)
}

fn preview_image(kind: ImageKind, bytes: &[u8]) -> Result<ProjectFile, String> {
    if matches!(kind, ImageKind::Svg) {
        std::str::from_utf8(bytes).map_err(|_| "The SVG preview requires UTF-8.")?;
        // The webview loads SVG only through an <img> element in image mode.
        return Ok(ProjectFile::Image {
            src: format!("data:image/svg+xml;base64,{}", STANDARD.encode(bytes)),
        });
    }
    let (bytes, format) = match kind {
        ImageKind::Icns => (icns_png(bytes)?, ImageFormat::Png),
        ImageKind::Raster(format) => (bytes, format),
        ImageKind::Svg => unreachable!(),
    };
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIMENSION);
    limits.max_image_height = Some(MAX_IMAGE_DIMENSION);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|error| format!("Could not decode the image: {error}"))?;
    let image = if image.width() > PREVIEW_DIMENSION || image.height() > PREVIEW_DIMENSION {
        image.thumbnail(PREVIEW_DIMENSION, PREVIEW_DIMENSION)
    } else {
        image
    };
    let mut png = Cursor::new(Vec::new());
    image
        .write_to(&mut png, ImageFormat::Png)
        .map_err(|error| format!("Could not create the image preview: {error}"))?;
    Ok(ProjectFile::Image {
        src: format!(
            "data:image/png;base64,{}",
            STANDARD.encode(png.into_inner())
        ),
    })
}

fn read_file(project: &str, file: &str) -> Result<ProjectFile, String> {
    let (path, metadata) = working_file(project, file)?;
    let image = ImageKind::from_path(Path::new(file));
    let (limit, size_error) = if image.is_some() {
        (
            MAX_IMAGE_BYTES,
            "This image exceeds the 8 MiB viewer limit.",
        )
    } else {
        (MAX_TEXT_BYTES, "This file exceeds the 4 MiB viewer limit.")
    };
    if metadata.len() > limit as u64 {
        return Err(size_error.into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    fs::File::open(path)
        .and_then(|file| file.take((limit + 1) as u64).read_to_end(&mut bytes))
        .map_err(|error| format!("Could not read the working file: {error}"))?;
    if bytes.len() > limit {
        return Err(size_error.into());
    }
    if let Some(kind) = image {
        return preview_image(kind, &bytes);
    }
    if bytes.contains(&0) {
        return Err("Binary files are unavailable in the code viewer.".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "The code viewer supports UTF-8 files.")?;
    Ok(ProjectFile::Text { text })
}

#[tauri::command]
pub async fn working_file_available(project: String, file: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || working_file(&project, &file).is_ok())
        .await
        .map_err(|error| format!("Could not check the working file: {error}"))
}

#[tauri::command]
pub async fn read_project_file(project: String, file: String) -> Result<ProjectFile, String> {
    tauri::async_runtime::spawn_blocking(move || read_file(&project, &file))
        .await
        .map_err(|error| format!("Could not read the working file: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewer_reads_only_bounded_text_inside_project() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        fs::create_dir(&root).unwrap();
        let project = root.to_str().unwrap();
        fs::write(root.join("source.cs"), "line 1\r\nline 2\r\n").unwrap();
        assert_eq!(
            read_file(project, "source.cs").unwrap(),
            ProjectFile::Text {
                text: "line 1\r\nline 2\r\n".into()
            }
        );
        let long_source = "long source line\n".repeat(20_000);
        fs::write(root.join("long.cs"), &long_source).unwrap();
        assert_eq!(
            read_file(project, "long.cs").unwrap(),
            ProjectFile::Text { text: long_source }
        );
        assert!(working_file(project, "source.cs").is_ok());
        assert!(working_file(project, "missing.cs").is_err());
        fs::write(temp.path().join("outside"), "private").unwrap();
        assert!(read_file(project, "../outside").is_err());
        assert!(read_file(project, temp.path().join("outside").to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path().join("outside"), root.join("link")).unwrap();
            assert!(read_file(project, "link").unwrap_err().contains("outside"));
        }
        for (name, bytes, expected) in [
            ("binary", vec![0], "Binary"),
            ("encoding", vec![255], "UTF-8"),
            ("large", vec![b'x'; MAX_TEXT_BYTES + 1], "4 MiB"),
        ] {
            fs::write(root.join(name), bytes).unwrap();
            assert!(read_file(project, name).unwrap_err().contains(expected));
        }
    }

    #[test]
    fn previews_agentrance_icons_and_common_images() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("icons");
        let project = root.to_str().unwrap();
        for name in ["icon-source.png", "icon.ico", "icon.icns", "dev/icon.svg"] {
            let ProjectFile::Image { src } = read_file(project, name).unwrap() else {
                panic!("{name} did not produce an image");
            };
            assert!(
                src.starts_with(if name.ends_with(".svg") {
                    "data:image/svg+xml;base64,"
                } else {
                    "data:image/png;base64,"
                }),
                "{name}"
            );
        }

        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().to_str().unwrap();
        let picture = image::RgbImage::from_pixel(3, 2, image::Rgb([100, 125, 150]));
        for name in ["example.jpg", "example.gif", "example.webp"] {
            picture.save(temp.path().join(name)).unwrap();
            assert!(matches!(
                read_file(project, name),
                Ok(ProjectFile::Image { .. })
            ));
        }
        fs::write(temp.path().join("bad.png"), "wrong format").unwrap();
        assert!(read_file(project, "bad.png")
            .unwrap_err()
            .contains("decode"));
        fs::File::create(temp.path().join("large.png"))
            .unwrap()
            .set_len((MAX_IMAGE_BYTES + 1) as u64)
            .unwrap();
        assert!(read_file(project, "large.png")
            .unwrap_err()
            .contains("8 MiB"));
    }
}
