use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::Manager;
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncWriteExt, BufWriter};

/// Fetch through the active local daemon. The webview never holds the file or chooses the host.
#[tauri::command]
pub async fn open_download(app: tauri::AppHandle, resource: String, name: String) -> Result<String, String> {
    let daemon = super::daemon_address();
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let path = save(&daemon, &resource, &name, &dir).await?;
    let shown = path.to_string_lossy().into_owned();
    app.opener().open_path(&shown, None::<&str>).map_err(|e| e.to_string())?;
    Ok(shown)
}

async fn save(daemon: &super::Daemon, resource: &str, name: &str, dir: &Path) -> Result<PathBuf, String> {
    let base = reqwest::Url::parse(&daemon.url).map_err(|e| e.to_string())?;
    let url = base.join(resource).map_err(|e| e.to_string())?;
    let segments: Vec<_> = url.path().split('/').collect();
    let route = match segments.as_slice() {
        ["", "api", "r", _, "groups", _, tail @ ..] | ["", "api", "groups", _, tail @ ..] => tail,
        _ => return Err("Invalid download path".into()),
    };
    if url.origin() != base.origin() || !matches!(route, ["file"] | ["attachments"] | ["library", "doc"]) {
        return Err("Invalid download path".into());
    }
    // The updater plugin has reqwest built so that no client can be made, not even for plain HTTP,
    // before a TLS provider is set, and sets one only when it looks for an update.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // The one the updater sets (an error: it was first). This client only speaks to 127.0.0.1.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .read_timeout(Duration::from_secs(150))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.get(url);
    if let Some(token) = &daemon.token {
        request = request.bearer_auth(token);
    }
    let mut res = request.send().await.map_err(|e| e.without_url().to_string())?;
    if !res.status().is_success() {
        let status = res.status();
        let mut bytes = Vec::new();
        while bytes.len() < 8192 {
            let Some(chunk) = res.chunk().await.map_err(|e| e.without_url().to_string())? else { break };
            bytes.extend_from_slice(&chunk[..chunk.len().min(8192 - bytes.len())]);
        }
        return Err(if bytes.is_empty() { status.to_string() } else { String::from_utf8_lossy(&bytes).into_owned() });
    }
    let (file, mut temp) = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?.into_parts();
    let mut file = BufWriter::with_capacity(256 * 1024, tokio::fs::File::from_std(file));
    while let Some(chunk) = res.chunk().await.map_err(|e| e.without_url().to_string())? {
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_matches('.');
    let name = Path::new(if clean.is_empty() { "download" } else { clean });
    let stem = name.file_stem().unwrap_or_default().to_string_lossy();
    let ext = name.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    for n in 1.. {
        let path = if n == 1 { dir.join(name) } else { dir.join(format!("{stem} ({n}){ext}")) };
        match temp.persist_noclobber(&path) {
            Ok(()) => return Ok(path),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => temp = e.path,
            Err(e) => return Err(e.error.to_string()),
        }
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, Read, Write};

    #[tokio::test]
    async fn streams_to_a_free_name_and_discards_incomplete_downloads() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let daemon = super::super::Daemon {
            url: format!("http://{}", listener.local_addr().unwrap()),
            token: Some("test".into()),
        };
        let serve = std::thread::spawn(move || {
            let block = [0x5a; 65536];
            for blocks in [1040, 1] {
                let (mut socket, _) = listener.accept().unwrap();
                let mut headers = String::new();
                let mut reader = std::io::BufReader::new(&socket);
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    headers.push_str(&line);
                }
                assert!(headers.to_lowercase().contains("authorization: bearer test"));
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    1040 * block.len()
                )
                .unwrap();
                for _ in 0..blocks {
                    socket.write_all(&block).unwrap();
                }
            }
        });
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("video.bin"), b"original").unwrap();
        let path = "/api/r/3/groups/4/attachments?name=video.bin";
        let saved = save(&daemon, path, "video.bin", dir.path()).await.unwrap();
        assert_eq!(saved.file_name().unwrap(), "video (2).bin");
        let mut file = std::fs::File::open(saved).unwrap();
        let mut block = [0; 65536];
        for _ in 0..1040 {
            file.read_exact(&mut block).unwrap();
            assert!(block.iter().all(|b| *b == 0x5a));
        }
        assert!(save(&daemon, path, "partial.bin", dir.path()).await.is_err());
        serve.join().unwrap();
        assert_eq!(dir.path().read_dir().unwrap().count(), 2);
        assert_eq!(std::fs::read(dir.path().join("video.bin")).unwrap(), b"original");
        assert!(save(&daemon, "//other.invalid/api/groups/1/file", "test", dir.path()).await.is_err());
    }
}
