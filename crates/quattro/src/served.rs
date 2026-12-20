//! Files served as they are (attachments, a group file's bytes, another computer's replies through
//! remote control) come out on the daemon's own address, where the app runs: they must never run
//! as a page there. Known harmless types keep their type, nothing is sniffed, scripts are
//! sandboxed, anything else is a download.

use std::path::Path;

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::Response;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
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
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "txt" | "md" | "log" | "json" | "csv" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// A file's bytes with its type and the headers below; with a `Range` request header (a video or
/// audio element seeking), only the part asked for.
pub async fn file(path: &Path, request: &HeaderMap) -> anyhow::Result<Response> {
    // Windows cannot open a directory as a file. Report the same error on every platform.
    if tokio::fs::metadata(path).await?.is_dir() {
        return Err(crate::coded::coded("is_folder", serde_json::json!({}), "that is a folder"));
    }
    let mut file = tokio::fs::File::open(path).await?;
    let len = file.metadata().await?.len();
    let asked = request.get(header::RANGE).and_then(|v| v.to_str().ok());
    let part = asked.map_or(Part::Whole, |r| part(r, len));
    let mut resp = match part {
        Part::Whole => {
            let stream = ReaderStream::with_capacity(file.take(len), 64 * 1024);
            let mut resp = Response::new(Body::from_stream(stream));
            resp.headers_mut().insert(header::CONTENT_LENGTH, len.into());
            resp
        }
        Part::Bytes(start, end) => {
            file.seek(std::io::SeekFrom::Start(start)).await?;
            let stream = ReaderStream::with_capacity(file.take(end - start + 1), 64 * 1024);
            let mut resp = Response::new(Body::from_stream(stream));
            *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
            let h = resp.headers_mut();
            h.insert(header::CONTENT_LENGTH, (end - start + 1).into());
            h.insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes {start}-{end}/{len}"))?);
            resp
        }
        Part::Unsatisfiable => {
            let mut resp = Response::new(Body::empty());
            *resp.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
            resp.headers_mut().insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes */{len}"))?);
            resp
        }
    };
    resp.headers_mut().insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    safe_headers(resp.headers_mut(), content_type(path));
    Ok(resp)
}

/// What a `Range` header asks of a file of `len` bytes.
#[derive(Debug, PartialEq, Eq)]
enum Part {
    /// No range, one that cannot be read, or several (a whole file answers those too).
    Whole,
    /// The bytes from the first to the second, inclusive.
    Bytes(u64, u64),
    Unsatisfiable,
}

/// `bytes=a-b`, `bytes=a-` or `bytes=-n` (the last n bytes); see RFC 9110 section 14.
fn part(range: &str, len: u64) -> Part {
    let Some(spec) = range.trim().strip_prefix("bytes=") else { return Part::Whole };
    if spec.contains(',') {
        return Part::Whole;
    }
    let Some((first, last)) = spec.trim().split_once('-') else { return Part::Whole };
    let num = |s: &str| s.trim().parse::<u64>().ok();
    match (first.trim().is_empty(), last.trim().is_empty()) {
        // the last n bytes
        (true, false) => match num(last) {
            Some(0) => Part::Unsatisfiable,
            Some(_) if len == 0 => Part::Unsatisfiable,
            Some(n) => Part::Bytes(len.saturating_sub(n), len - 1),
            None => Part::Whole,
        },
        (false, open) => {
            let Some(start) = num(first) else { return Part::Whole };
            let end = if open { Some(u64::MAX) } else { num(last) };
            match end {
                Some(end) if end < start => Part::Whole,
                Some(_) if start >= len => Part::Unsatisfiable,
                Some(end) => Part::Bytes(start, end.min(len - 1)),
                None => Part::Whole,
            }
        }
        (true, true) => Part::Whole,
    }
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
            | "video/mp4"
            | "video/webm"
            | "video/quicktime"
            | "audio/mpeg"
            | "audio/mp4"
            | "audio/wav"
            | "audio/ogg"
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

    #[test]
    fn video_and_audio_keep_their_type() {
        let ct = |name: &str| {
            let mut h = HeaderMap::new();
            safe_headers(&mut h, content_type(Path::new(name)));
            (h[header::CONTENT_TYPE].to_str().unwrap().to_string(), h.contains_key(header::CONTENT_DISPOSITION))
        };
        for (name, want) in [
            ("clip.MP4", "video/mp4"),
            ("clip.m4v", "video/mp4"),
            ("clip.webm", "video/webm"),
            ("clip.mov", "video/quicktime"),
            ("a.mp3", "audio/mpeg"),
            ("a.m4a", "audio/mp4"),
            ("a.wav", "audio/wav"),
            ("a.ogg", "audio/ogg"),
        ] {
            assert_eq!(ct(name), (want.to_string(), false), "{name}");
        }
        assert_eq!(ct("clip.avi"), ("application/octet-stream".to_string(), true), "unknown: a download");
    }

    #[test]
    fn ranges() {
        assert_eq!(part("bytes=0-99", 1000), Part::Bytes(0, 99));
        assert_eq!(part("bytes=900-2000", 1000), Part::Bytes(900, 999), "the end is cut to the file");
        assert_eq!(part("bytes=500-", 1000), Part::Bytes(500, 999));
        assert_eq!(part("bytes=-100", 1000), Part::Bytes(900, 999), "the last 100 bytes");
        assert_eq!(part("bytes=-5000", 1000), Part::Bytes(0, 999));
        assert_eq!(part("bytes=1000-", 1000), Part::Unsatisfiable);
        assert_eq!(part("bytes=1000-1001", 1000), Part::Unsatisfiable);
        assert_eq!(part("bytes=-0", 1000), Part::Unsatisfiable);
        assert_eq!(part("bytes=0-", 0), Part::Unsatisfiable, "an empty file has no bytes");
        assert_eq!(part("bytes=0-1,5-9", 1000), Part::Whole, "several ranges: the whole file");
        for whole in ["bytes=9-1", "bytes=x-1", "bytes=-", "items=0-1", "bytes 0-1"] {
            assert_eq!(part(whole, 1000), Part::Whole, "{whole}");
        }
    }

    #[tokio::test]
    async fn a_range_gets_its_part() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        let bytes: Vec<u8> = (0..=255u8).cycle().take(1000).collect();
        std::fs::write(&path, &bytes).unwrap();
        let get = |range: Option<&str>| {
            let mut h = HeaderMap::new();
            if let Some(r) = range {
                h.insert(header::RANGE, HeaderValue::from_str(r).unwrap());
            }
            let path = path.clone();
            async move { file(&path, &h).await.unwrap() }
        };
        let body = |r: Response| async { axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap().to_vec() };

        let whole = get(None).await;
        assert_eq!(whole.status(), StatusCode::OK);
        assert_eq!(whole.headers()[header::ACCEPT_RANGES], "bytes");
        assert_eq!(whole.headers()[header::CONTENT_TYPE], "video/mp4");
        assert_eq!(body(whole).await, bytes);

        for (range, from, to) in [("bytes=10-19", 10, 19), ("bytes=990-", 990, 999), ("bytes=-3", 997, 999)] {
            let r = get(Some(range)).await;
            assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT, "{range}");
            assert_eq!(r.headers()[header::CONTENT_RANGE], format!("bytes {from}-{to}/1000"));
            assert_eq!(r.headers()[header::CONTENT_LENGTH], (to - from + 1).to_string());
            assert_eq!(r.headers()[header::CONTENT_TYPE], "video/mp4");
            assert_eq!(body(r).await, bytes[from..=to], "{range}");
        }

        let past = get(Some("bytes=1000-")).await;
        assert_eq!(past.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(past.headers()[header::CONTENT_RANGE], "bytes */1000");
        assert!(body(past).await.is_empty());

        let several = get(Some("bytes=0-1,5-9")).await;
        assert_eq!(several.status(), StatusCode::OK);
        assert_eq!(body(several).await.len(), 1000);
    }

    #[tokio::test]
    async fn streams_large_files_in_chunks() {
        use futures_util::StreamExt;
        use std::io::{Seek, SeekFrom, Write};

        let dir = std::env::temp_dir().join(format!("quattro-stream-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(file(&dir, &HeaderMap::new()).await.is_err());
        let path = dir.join("large.bin");
        let mut output = std::fs::File::create(&path).unwrap();
        let len = (65 << 20) + 1;
        output.seek(SeekFrom::Start(len - 1)).unwrap();
        output.write_all(&[255]).unwrap();
        drop(output);

        let response = file(&path, &HeaderMap::new()).await.unwrap();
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
