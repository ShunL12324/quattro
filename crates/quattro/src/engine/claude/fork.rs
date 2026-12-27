//! Copy a session transcript up to the requested conversation step.

use super::sessions::transcript;
use super::settings::{read_shell_vars, save_state, setup_of};
use crate::engine::{TurnCtx, parse_json, str_at};
use crate::text::hex;
use anyhow::{Context, Result};
use serde_json::Value;

/// A copy of a session up to a moment, for the member: its transcript so far under a new id, which
/// `wake` then starts like any session without a job. (`--resume-session-at` cuts only with `-p`;
/// `--bg` ignores it and copies everything: Claude Code 2.1.355.)
pub(in crate::engine) async fn fork(ctx: &TurnCtx<'_>, from: &crate::work::fork::Source) -> Result<String> {
    read_shell_vars().await;
    let source = transcript(&from.session).context("its transcript is gone")?;
    let text = tokio::fs::read_to_string(&source).await?;
    let id = new_session_id()?;
    let copy = cut(&text, from.at, &id).context("nothing was said in it by then")?;
    tokio::fs::write(source.with_file_name(format!("{id}.jsonl")), copy).await?;
    save_state(ctx, &id, &setup_of(ctx))?;
    Ok(id)
}

fn new_session_id() -> Result<String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|e| anyhow::anyhow!("no randomness for a session id: {e}"))?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    Ok([&b[..4], &b[4..6], &b[6..8], &b[8..10], &b[10..]].map(hex).join("-"))
}

/// A transcript up to the first line after `at`, under another session id. A step running then
/// is kept with its result, or left out whole when it has none yet: a session cannot go on from a
/// call without one. A compaction is kept whole or not at all: its mark drops everything before it,
/// and the summary that stands for that comes a few lines later. `None`: no answer in it yet.
fn cut(text: &str, at: chrono::DateTime<chrono::FixedOffset>, id: &str) -> Option<String> {
    let mut lines = vec![];
    let mut calls = std::collections::HashSet::new();
    // where it can end while a call is open: before the message that made it
    let (mut end, mut answered) = (None, false);
    // (the file is written to meanwhile: a last line cut short is not taken)
    for line in text.lines() {
        let Some(mut v) = parse_json(line) else { continue };
        let kind = str_at(&v, "/type").unwrap_or("").to_string();
        let compacted = str_at(&v, "/subtype") == Some("compact_boundary");
        let late =
            str_at(&v, "/timestamp").and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).is_some_and(|t| t > at);
        if late && (calls.is_empty() || compacted) {
            break;
        }
        if compacted {
            calls.clear();
            end = None;
        }
        if matches!(kind.as_str(), "user" | "assistant") && v["isSidechain"] != true {
            if calls.is_empty() {
                end = Some((lines.len(), answered));
            }
            for part in v.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
                match str_at(part, "/type") {
                    Some("tool_use") => calls.extend(str_at(part, "/id").map(String::from)),
                    Some("tool_result") => {
                        calls.remove(str_at(part, "/tool_use_id").unwrap_or(""));
                    }
                    _ => {}
                }
            }
            answered |= kind == "assistant";
            if calls.is_empty() {
                end = None;
            }
        }
        if v.get("sessionId").is_some() {
            v["sessionId"] = id.into();
        }
        lines.push(v.to_string());
    }
    let (n, answered) = end.unwrap_or((lines.len(), answered));
    answered.then(|| {
        let mut transcript = String::new();
        for line in &lines[..n] {
            transcript.push_str(line);
            transcript.push('\n');
        }
        transcript
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_transcript_is_cut_between_steps() {
        let line = |kind: &str, s: u32, content: Value| {
            json!({ "type": kind, "sessionId": "old", "timestamp": format!("2026-01-01T00:00:{s:02}.000Z"),
                    "message": { "content": content } })
            .to_string()
        };
        let call = |id: &str| json!([{ "type": "tool_use", "id": id }]);
        let result = |id: &str| json!([{ "type": "tool_result", "tool_use_id": id }]);
        let text = [
            json!({ "type": "mode", "sessionId": "old" }).to_string(),
            line("user", 1, "one".into()),
            line("assistant", 10, call("a")),
            line("user", 20, result("a")),
            line("assistant", 30, call("b")),
        ]
        .join("\n");
        let kept = |s: u32| {
            let at = chrono::DateTime::parse_from_rfc3339(&format!("2026-01-01T08:00:{s:02}+08:00")).unwrap();
            cut(&text, at, "new").map(|t| {
                assert!(!t.contains("old") && t.ends_with('\n'));
                t.lines().count()
            })
        };
        assert_eq!(kept(5), None, "nothing answered yet");
        assert_eq!(kept(15), Some(4), "the step running then, with its result");
        assert_eq!(kept(25), Some(4));
        assert_eq!(kept(40), Some(4), "a call without its result is left out");

        // a compaction: its mark, lines older than that, and the summary
        let text = [
            line("user", 1, "one".into()),
            line("assistant", 10, "two".into()),
            json!({ "type": "system", "subtype": "compact_boundary", "sessionId": "old",
                    "timestamp": "2026-01-01T00:00:20.000Z" })
            .to_string(),
            line("attachment", 18, Value::Null),
            line("user", 17, "the summary".into()),
            line("assistant", 30, "three".into()),
        ]
        .join("\n");
        let kept = |s: u32| {
            let at = chrono::DateTime::parse_from_rfc3339(&format!("2026-01-01T00:00:{s:02}Z")).unwrap();
            cut(&text, at, "new").map(|t| t.lines().count())
        };
        assert_eq!(kept(15), Some(2), "nothing of a compaction after it");
        assert_eq!(kept(19), Some(2), "never its mark without its summary");
        assert_eq!(kept(25), Some(5), "nor less than all of one before it");
    }
}
