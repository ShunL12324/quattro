//! Files served as they are (attachments, a group file's bytes, another computer's replies through
//! remote control) come out on the daemon's own address, where the app runs: they must never run
//! as a page there. Known harmless types keep their type, nothing is sniffed, scripts are
//! sandboxed, anything else is a download.

use std::path::Path;

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::Response;
use tokio::io::AsyncReadExt;
use tokio_util::io::ReaderStream;

/// The type a file is served as, by its extension.
pub fn content_type(path: &Path) -> &'static str {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "txt" | "md" | "log" | "json" | "csv" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// A file's bytes with its type and the headers below.
pub async fn file(path: &Path) -> anyhow::Result<Response> {
    // Windows cannot open a directory as a file. Report the same error on every platform.
    if tokio::fs::metadata(path).await?.is_dir() {
        return Err(crate::coded::coded("is_folder", serde_json::json!({}), "that is a folder"));
    }
    let file = tokio::fs::File::open(path).await?;
    let len = file.metadata().await?.len();
    let stream = ReaderStream::with_capacity(file.take(len), 64 * 1024);
    let mut resp = Response::new(Body::from_stream(stream));
    resp.headers_mut().insert(header::CONTENT_LENGTH, len.into());
    safe_headers(resp.headers_mut(), content_type(path));
    Ok(resp)
}

/// Sets the type (only known harmless ones pass) and the headers that keep it from running.
pub fn safe_headers(h: &mut HeaderMap, content_type: &str) {
    let media = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let known = matches!(
        media.as_str(),
        "application/json"
            | "text/plain"
            | "text/event-stream"
            | "application/pdf"
            | "image/png"
            | "image/jpeg"
            | "image/gif"
            | "image/webp"
            | "image/bmp"
            | "image/svg+xml"
    );
    let ct = if !known {
        HeaderValue::from_static("application/octet-stream")
    } else if media == "text/plain" {
        HeaderValue::from_static("text/plain; charset=utf-8")
    } else {
        HeaderValue::from_str(&media).unwrap_or(HeaderValue::from_static("application/octet-stream"))
    };
    h.insert(header::CONTENT_TYPE, ct);
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    if !known {
        h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
    }
    // (a sandboxed PDF does not open in the webview's viewer; PDF runs no script on this origin)
    if media != "application/pdf" {
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'"),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_by_type() {
        let h = |name: &str| {
            let mut h = HeaderMap::new();
            safe_headers(&mut h, content_type(Path::new(name)));
            h
        };
        let png = h("a.PNG");
        assert_eq!(png[header::CONTENT_TYPE], "image/png");
        assert_eq!(png[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert!(png.contains_key(header::CONTENT_SECURITY_POLICY));
        assert!(!png.contains_key(header::CONTENT_DISPOSITION));
        let html = h("page.html");
        assert_eq!(html[header::CONTENT_TYPE], "application/octet-stream");
        assert_eq!(html[header::CONTENT_DISPOSITION], "attachment");
        assert!(!h("doc.pdf").contains_key(header::CONTENT_SECURITY_POLICY));
        assert_eq!(h("notes.md")[header::CONTENT_TYPE], "text/plain; charset=utf-8");
    }

    #[tokio::test]
    async fn streams_large_files_in_chunks() {
        use futures_util::StreamExt;
        use std::io::{Seek, SeekFrom, Write};

        let dir = std::env::temp_dir().join(format!("quattro-stream-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(file(&dir).await.is_err());
        let path = dir.join("large.bin");
        let mut output = std::fs::File::create(&path).unwrap();
        let len = (65 << 20) + 1;
        output.seek(SeekFrom::Start(len - 1)).unwrap();
        output.write_all(&[255]).unwrap();
        drop(output);

        let response = file(&path).await.unwrap();
        assert_eq!(response.headers()[header::CONTENT_LENGTH], len.to_string());
        let mut chunks = response.into_body().into_data_stream();
        let mut received = 0;
        while let Some(chunk) = chunks.next().await {
            let chunk = chunk.unwrap();
            assert!(chunk.len() < len as usize);
            received += chunk.len() as u64;
            if received == len {
                assert_eq!(chunk.last(), Some(&255));
            }
        }
        assert_eq!(received, len);
        drop(chunks);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
