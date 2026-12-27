//! HTTP routes for member turn history and reverse-paged run logs.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use super::{ApiResult, AppState, group, ok, yes};

#[derive(Deserialize)]
pub(super) struct RunQuery {
    member: Option<String>,
    limit: Option<i64>,
    /// Older runs than this one (the member page's "more").
    before: Option<i64>,
}

pub(super) async fn list_runs(State(app): AppState, Path(key): Path<String>, Query(q): Query<RunQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().runs(g.id, q.member.as_deref(), q.before, q.limit.unwrap_or(50))?)
}

#[derive(Deserialize)]
pub(super) struct Tail {
    lines: Option<usize>,
    before: Option<u64>,
    after: Option<u64>,
    page: Option<String>,
}

/// One turn: its summary (what a message's `run_id` points at).
pub(super) async fn show_run(State(app): AppState, Path(id): Path<i64>) -> ApiResult {
    ok(app.db().run(id)?)
}

pub(super) async fn run_log(State(app): AppState, Path(id): Path<i64>, Query(q): Query<Tail>) -> ApiResult<Response> {
    let run = app.db().run(id)?;
    let (text, before, end) =
        tokio::task::spawn_blocking(move || log_page(&run.log_path, q.before, q.after, q.lines.unwrap_or(200)))
            .await??;
    if q.after.is_some() || yes(&q.page) || q.before.is_some() {
        Ok(Json(json!({ "text": text, "before": before, "end": end })).into_response())
    } else {
        Ok(text.into_response())
    }
}

fn log_page(path: &str, before: Option<u64>, after: Option<u64>, lines: usize) -> std::io::Result<(String, u64, u64)> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((String::new(), 0, 0)),
        Err(e) => return Err(e),
    };
    let length = file.metadata()?.len();
    let end = before.unwrap_or(length).min(length);
    if lines == 0 {
        return Ok((String::new(), end, end));
    }
    let floor = after.filter(|n| *n <= end).unwrap_or(0);
    let mut start = end;
    let mut remaining = lines;
    let mut block = [0u8; 8192];
    'scan: while start > floor {
        let n = usize::try_from(start - floor).map_or(block.len(), |n| n.min(block.len()));
        start -= n as u64;
        file.seek(SeekFrom::Start(start))?;
        file.read_exact(&mut block[..n])?;
        for i in (0..n).rev() {
            let after = start + i as u64 + 1;
            if block[i] == b'\n' && after < end {
                remaining -= 1;
                if remaining == 0 {
                    start = after;
                    break 'scan;
                }
            }
        }
    }
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(end - start).read_to_end(&mut bytes)?;
    if after.is_some() {
        // A running process can be partway through writing a multibyte character. Re-read
        // those trailing bytes next time, and keep line endings to join partial lines.
        if let Err(e) = std::str::from_utf8(&bytes)
            && e.error_len().is_none()
        {
            bytes.truncate(e.valid_up_to());
        }
        return Ok((String::from_utf8_lossy(&bytes).into_owned(), start, start + bytes.len() as u64));
    }
    Ok((String::from_utf8_lossy(&bytes).lines().collect::<Vec<_>>().join("\n"), start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_pages_use_exclusive_byte_offsets() {
        use std::io::Write;
        let mut file = tempfile::NamedTempFile::new().unwrap();
        let prefix = "前".repeat(4000);
        write!(file, "{prefix}\r\n\n行二\r\n末尾").unwrap();
        let p = file.path().to_str().unwrap();
        let (tail, start, end) = log_page(p, None, None, 2).unwrap();
        assert_eq!(tail, "行二\n末尾");
        assert_eq!(log_page(p, None, Some(start), 2).unwrap(), ("行二\r\n末尾".into(), start, end));
        assert_eq!(log_page(p, None, Some(end), 2).unwrap(), (String::new(), end, end));
        assert_eq!(end, file.as_file().metadata().unwrap().len());
        assert_eq!(log_page(p, Some(start), None, 2).unwrap(), (format!("{prefix}\n"), 0, start));
        assert_eq!(log_page(p, None, None, 0).unwrap(), (String::new(), end, end));
    }
}
