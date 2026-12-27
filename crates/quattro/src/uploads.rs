//! Streaming file uploads staged in a folder and published only once complete.

use std::time::Duration;

use anyhow::Context;
use tokio_stream::StreamExt;

pub(crate) async fn save_upload(
    dir: &std::path::Path,
    name: &str,
    body: axum::body::Body,
) -> anyhow::Result<(std::path::PathBuf, u64)> {
    let (mut temp, size) = stage_body(dir, body, None).await?;
    loop {
        let path = dir.join(crate::attachments::stored_name(name));
        match temp.persist_noclobber(&path) {
            Ok(()) => return Ok((path, size)),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = e.path;
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            Err(e) => return Err(e.error).context("publishing attachment"),
        }
    }
}

// Finish a rejected HTTP/1 upload so closing a connection with unread bytes does not
// reset it before the client receives the error. Bound the wait for an unfinished sender.
pub(crate) async fn discard_rejected_body(mut stream: axum::body::BodyDataStream) {
    let _ =
        tokio::time::timeout(Duration::from_secs(5), async { while let Some(Ok(_)) = stream.next().await {} }).await;
}

pub(crate) async fn stage_body(
    dir: &std::path::Path,
    body: axum::body::Body,
    limit: Option<u64>,
) -> anyhow::Result<(tempfile::TempPath, u64)> {
    use tokio::io::{AsyncWriteExt, BufWriter};

    tokio::fs::create_dir_all(dir).await?;
    // The temporary path removes an unfinished upload on error or cancellation.
    let (file, temp) = tempfile::NamedTempFile::new_in(dir)?.into_parts();
    let mut file = BufWriter::with_capacity(256 * 1024, tokio::fs::File::from_std(file));
    let mut stream = body.into_data_stream();
    let mut size = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.context("receiving file")?;
        size += chunk.len() as u64;
        if limit.is_some_and(|n| size > n) {
            drop(file);
            drop(temp);
            discard_rejected_body(stream).await;
            return Err(crate::library::too_large());
        }
        file.write_all(&chunk).await.context("saving file")?;
    }
    file.flush().await.context("saving file")?;
    drop(file);
    Ok((temp, size))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, Bytes};

    #[tokio::test]
    async fn interrupted_upload_removes_partial_file() {
        let dir = tempfile::tempdir().unwrap();
        let stream = tokio_stream::iter([Ok(Bytes::from(vec![0; 512 * 1024])), Err(std::io::Error::other("cut off"))]);
        let error = save_upload(dir.path(), "interrupted.mp4", Body::from_stream(stream)).await.unwrap_err();
        assert!(format!("{error:#}").contains("cut off"));
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}
