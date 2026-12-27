//! Streaming file uploads staged in a folder and published only once complete.

use std::path::{Path, PathBuf};
use std::pin::pin;
use std::time::Duration;

use anyhow::Context;
use futures_util::{Stream, StreamExt};

pub(crate) async fn save_upload<S, B, E>(dir: &Path, name: &str, stream: S) -> anyhow::Result<(PathBuf, u64)>
where
    S: Stream<Item = Result<B, E>>,
    B: AsRef<[u8]>,
    E: Into<anyhow::Error>,
{
    let (mut temp, size) = stage_body(dir, stream, None).await?;
    loop {
        let path = dir.join(crate::files::attachments::stored_name(name));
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
pub(crate) async fn discard_rejected_body<S, B, E>(stream: S)
where
    S: Stream<Item = Result<B, E>>,
{
    let mut stream = pin!(stream);
    let _ =
        tokio::time::timeout(Duration::from_secs(5), async { while let Some(Ok(_)) = stream.next().await {} }).await;
}

pub(crate) async fn stage_body<S, B, E>(
    dir: &Path,
    stream: S,
    limit: Option<u64>,
) -> anyhow::Result<(tempfile::TempPath, u64)>
where
    S: Stream<Item = Result<B, E>>,
    B: AsRef<[u8]>,
    E: Into<anyhow::Error>,
{
    use tokio::io::{AsyncWriteExt, BufWriter};

    tokio::fs::create_dir_all(dir).await?;
    // The temporary path removes an unfinished upload on error or cancellation.
    let (file, temp) = tempfile::NamedTempFile::new_in(dir)?.into_parts();
    let mut file = BufWriter::with_capacity(256 * 1024, tokio::fs::File::from_std(file));
    let mut stream = pin!(stream);
    let mut size = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.into().context("receiving file"))?;
        let bytes = chunk.as_ref();
        size += bytes.len() as u64;
        if limit.is_some_and(|n| size > n) {
            drop(file);
            drop(temp);
            discard_rejected_body(stream).await;
            return Err(crate::library::too_large());
        }
        file.write_all(bytes).await.context("saving file")?;
    }
    file.flush().await.context("saving file")?;
    drop(file);
    Ok((temp, size))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn interrupted_upload_removes_partial_file() {
        let dir = tempfile::tempdir().unwrap();
        let stream = tokio_stream::iter([Ok(vec![0u8; 512 * 1024]), Err(std::io::Error::other("cut off"))]);
        let error = save_upload(dir.path(), "interrupted.mp4", stream).await.unwrap_err();
        assert!(format!("{error:#}").contains("cut off"));
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}
