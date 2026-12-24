//! Attachments live outside SQLite. Only a fully written file gets an id visible to readers.

use std::collections::BTreeSet;
use std::fmt::Write;
use std::path::{Path, PathBuf};

use anyhow::Context;
use axum::body::Body;
use futures_util::StreamExt;
use pulldown_cmark::{Event, Parser, Tag};
use tokio::io::AsyncWriteExt;

use crate::contract::{File, Id, Refusal};
use crate::flow::{Error, refuse};
use crate::store::{Store, Tx};

pub(crate) const LIMIT: u64 = 100 * 1024 * 1024;

fn valid_name(name: &str) -> bool {
    !name.trim().is_empty() && !name.contains(['/', '\\']) && !name.chars().any(char::is_control)
}

pub(crate) fn image_type(name: &str) -> Option<&'static str> {
    match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

pub(crate) async fn save(store: &Store, home: &Path, name: String, body: Body) -> Result<File, Error> {
    save_limited(store, home, name, body, LIMIT).await
}

async fn save_limited(store: &Store, home: &Path, name: String, body: Body, limit: u64) -> Result<File, Error> {
    if !valid_name(&name) {
        return Err(refuse(Refusal::Invalid, "give a file name without a path"));
    }
    let dir = home.join("files");
    tokio::fs::create_dir_all(&dir).await.context("creating the attachment folder")?;
    // Only a short, ordinary extension goes on disk. The original name stays in the database.
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext)
        .filter(|e| !e.is_empty() && e.len() <= 16 && e.bytes().all(|b| b.is_ascii_alphanumeric()));
    let suffix = ext.map_or(String::new(), |ext| format!(".{ext}"));
    let temp = tempfile::Builder::new()
        .prefix("upload-")
        .suffix(&suffix)
        .tempfile_in(dir)
        .context("creating an attachment")?;
    let (out, path) = temp.into_parts();
    let mut out = tokio::fs::File::from_std(out);
    let mut size = 0;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|_| refuse(Refusal::Invalid, "could not read the upload"))?;
        size += bytes.len() as u64;
        if size > limit {
            return Err(refuse(Refusal::Invalid, "the file exceeds 100 MB"));
        }
        out.write_all(&bytes).await.context("writing an attachment")?;
    }
    out.flush().await.context("finishing an attachment")?;
    drop(out);
    let leaf = path.file_name().and_then(|n| n.to_str()).context("invalid attachment path")?.to_string();
    // A published link can name a file from any post. Its id fits exactly in a JavaScript number.
    let mut random = [0; 8];
    getrandom::fill(&mut random).context("choosing an attachment id")?;
    let id = Id((u64::from_le_bytes(random) % ((1 << 53) - 1) + 1) as i64);
    let file = File { id, name, size: size as i64 };
    // Make the path permanent before committing; remove it again if publication fails.
    let path = path.keep().context("keeping an attachment")?;
    if let Err(e) = store.add_file(&file, &leaf) {
        let _ = tokio::fs::remove_file(path).await;
        return Err(e.into());
    }
    Ok(file)
}

pub(crate) fn link(file: &File) -> String {
    let image = if image_type(&file.name).is_some() { "!" } else { "" };
    let label = file.name.replace('\\', "").replace('[', "(").replace(']', ")");
    format!("{image}[{label}](quattro:file/{})", file.id.0)
}

pub(crate) fn path(home: &Path, leaf: &str) -> PathBuf {
    home.join("files").join(leaf)
}

/// The files a text links to. Code examples stay examples.
pub(crate) fn named(text: &str) -> BTreeSet<i64> {
    let mut ids = BTreeSet::new();
    if !text.contains("quattro:file/") {
        return ids;
    }
    for event in Parser::new(text) {
        if let Event::Start(Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. }) = event
            && let Some(id) = dest_url.strip_prefix("quattro:file/").and_then(|n| n.parse::<i64>().ok())
        {
            ids.insert(id);
        }
    }
    ids
}

/// Expand only links in the actual text delivered to the session.
pub(crate) fn tell(tx: &Tx, home: &Path, mut text: String) -> rusqlite::Result<String> {
    for id in named(&text) {
        if let Some((_, leaf)) = tx.file(Id(id))? {
            let _ = writeln!(text, "\nFile {id}: {}", path(home, &leaf).display());
        }
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Bytes;

    #[test]
    fn a_split_post_keeps_paths_from_its_source_and_comment_branch() -> anyhow::Result<()> {
        let store = Store::memory();
        let home = Path::new("forum");
        for (id, name) in [(1, "source.txt"), (2, "comment.txt")] {
            store.add_file(&File { id: Id(id), name: name.into(), size: 0 }, name)?;
        }
        let (prompt, read) = store.write(|tx| -> anyhow::Result<_> {
            let project = tx.add_project("demo", "project", &[])?;
            let (post, _) = tx.add_post("p", project, ("Source", "[a](quattro:file/1)"), None, None)?;
            let parent = tx.add_comment("open", post, None, (None, None), "```rust")?;
            let child = tx.add_comment("child", post, Some(parent), (None, None), "[b](quattro:file/2)")?;
            let origin = crate::contract::Origin { post: Id(post), comment: Some(Id(child)) };
            let (split, moderator) = tx.add_post("split", project, ("Split", "Follow this"), None, Some(&origin))?;
            let session = tx.session(tx.session_in(split, moderator)?)?.unwrap();
            let prompt = crate::run::thread(tx, home, split, &session, None)?.all(&[]);
            let read = crate::run::thread(tx, home, post, &session, None)?.whole();
            Ok((prompt, read))
        })?;
        for name in ["source.txt", "comment.txt"] {
            let shown = path(home, name).display().to_string();
            assert!(prompt.contains(&shown) && read.contains(&shown), "{shown}");
        }
        Ok(())
    }

    #[tokio::test]
    async fn incomplete_uploads_leave_no_file_and_published_paths_survive_reopening() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        let db = home.join("quattro.db");
        let store = Store::open(&db).unwrap();
        let chunks = || {
            Body::from_stream(futures_util::stream::iter([
                Ok::<_, std::io::Error>(Bytes::from_static(b"12")),
                Ok(Bytes::from_static(b"34")),
            ]))
        };
        assert!(save_limited(&store, home, "../escape".into(), chunks(), 4).await.is_err());
        assert!(save_limited(&store, home, "over".into(), chunks(), 3).await.is_err());
        let broken = Body::from_stream(futures_util::stream::iter([
            Ok(Bytes::from_static(b"12")),
            Err(std::io::Error::other("disconnected")),
        ]));
        assert!(save_limited(&store, home, "short".into(), broken, 4).await.is_err());
        assert_eq!(home.join("files").read_dir().unwrap().count(), 0);
        let meta = save_limited(&store, home, "[ok].txt".into(), chunks(), 4).await.unwrap();
        assert_eq!(meta.size, 4);
        drop(store);
        let store = Store::open(&db).unwrap();
        let link = link(&meta);
        assert!(link.starts_with("[(ok).txt]"));
        let read = |s| store.write(|tx| tell(tx, home, s)).unwrap();
        let code = format!("`{link}`");
        assert_eq!(read(code.clone()), code);
        let shown = read(format!("{link}\n\n{link}"));
        assert_eq!(shown.matches("\nFile ").count(), 1);
        let (_, file) = shown.lines().last().unwrap().split_once(": ").unwrap();
        assert_eq!(std::fs::read(file).unwrap(), b"1234");
    }
}
