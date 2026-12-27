//! Deliver messages to the socket of a live Claude session.

use super::sessions::Live;
use crate::engine::{parse_json, str_at};
use anyhow::{Context, Result};
use serde_json::json;
use sha2::{Digest, Sha256};

#[cfg(test)]
use super::INBOX;
use super::settings::config_dir;
use crate::text::hex;
use tokio::io::AsyncWriteExt;

/// Writes a message into a live session's inbox: it takes it now, mid-turn if it is working.
pub(super) async fn deliver(live: &Live, session: &str, text: &str) -> Result<()> {
    #[cfg(test)]
    if INBOX.with_borrow_mut(|inbox| inbox.as_mut().map(|all| all.push(text.to_string())).is_some()) {
        return Ok(());
    }
    let mut frames = String::new();
    if let Some(token) = peer_token(live) {
        frames.push_str(&json!({ "type": "auth", "token": token }).to_string());
        frames.push('\n');
    }
    frames.push_str(
        &json!({
            "type": "user",
            "message": { "role": "user", "content": text },
            "priority": "next",
            "session_id": session,
        })
        .to_string(),
    );
    frames.push('\n');
    write_socket(&live.socket, frames.as_bytes()).await.with_context(|| format!("writing to the inbox of {session}"))
}

fn peer_token(live: &Live) -> Option<String> {
    let path = if cfg!(windows) { live.socket.to_lowercase() } else { live.socket.clone() };
    let hash = hex(&Sha256::digest(path.as_bytes()));
    let file = config_dir().join("sessions").join(format!("{}.{hash}.key", live.pid));
    let v = std::fs::read_to_string(file).ok().and_then(|t| parse_json(&t))?;
    str_at(&v, "/peerToken").map(String::from)
}

#[cfg(windows)]
async fn write_socket(path: &str, bytes: &[u8]) -> Result<()> {
    use std::time::Duration;
    use tokio::net::windows::named_pipe::ClientOptions;
    const PIPE_BUSY: i32 = 231;
    let mut tries = 0;
    let mut pipe = loop {
        match ClientOptions::new().open(path) {
            Ok(p) => break p,
            Err(e) if e.raw_os_error() == Some(PIPE_BUSY) && tries < 20 => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(e) => return Err(e.into()),
        }
    };
    pipe.write_all(bytes).await?;
    pipe.flush().await?;
    Ok(())
}

#[cfg(not(windows))]
async fn write_socket(path: &str, bytes: &[u8]) -> Result<()> {
    let mut s = tokio::net::UnixStream::connect(path).await?;
    s.write_all(bytes).await?;
    s.shutdown().await?;
    Ok(())
}
