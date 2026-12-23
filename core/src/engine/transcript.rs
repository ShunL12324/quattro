//! Claude Code's transcript of a conversation (`<config>/projects/<dir>/<session>.jsonl`): what a
//! run did, said and used.

use std::collections::HashMap;
use std::path::Path;

use serde_json::Value;

use super::fault::Fault;
use crate::contract::Tokens;
use crate::model::plain_line;

pub fn str_at<'a>(v: &'a Value, pointer: &str) -> Option<&'a str> {
    v.pointer(pointer).and_then(Value::as_str)
}

/// What a run showed in the transcript so far.
#[derive(Default)]
pub struct Seen {
    /// The session took the message.
    pub working: bool,
    /// It said its last: nothing after it is left to do.
    pub ended: bool,
    /// The last API error.
    pub error: Option<Fault>,
    /// What the member said last on its way, in one line.
    pub says: Option<String>,
    /// Per model response: the transcript writes one as several entries, each with its usage so far.
    used: HashMap<String, Tokens>,
}

impl Seen {
    pub fn entry(&mut self, v: &Value) {
        match str_at(v, "/type") {
            Some("assistant") => {
                self.working = true;
                self.ended = matches!(str_at(v, "/message/stop_reason"), Some("end_turn" | "stop_sequence"));
                if v.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true) {
                    let (kind, status) = (str_at(v, "/error"), v.get("apiErrorStatus").and_then(Value::as_u64));
                    self.error = Some(Fault::claude(kind.unwrap_or_default(), status, said(v).unwrap_or_default()));
                    return;
                }
                self.error = None;
                if let Some(text) = said(v).filter(|_| !self.ended) {
                    self.says = Some(plain_line(text, 200));
                }
                if let (Some(id), Some(u)) = (str_at(v, "/message/id"), v.pointer("/message/usage")) {
                    let n = |k: &str| u.get(k).and_then(Value::as_i64).unwrap_or(0);
                    let used = Tokens {
                        input: n("input_tokens") + n("cache_creation_input_tokens"),
                        cached: n("cache_read_input_tokens"),
                        output: n("output_tokens"),
                    };
                    let so_far = self.used.entry(id.to_string()).or_default();
                    so_far.input = so_far.input.max(used.input);
                    so_far.cached = so_far.cached.max(used.cached);
                    so_far.output = so_far.output.max(used.output);
                }
            }
            Some("user") => {
                self.ended = false;
                // (a prompt is text; what tools answer is not)
                self.working |= v.pointer("/message/content").is_some_and(Value::is_string);
            }
            _ => {}
        }
    }

    pub fn used(&self) -> Tokens {
        self.used.values().fold(Tokens::default(), |a, u| Tokens {
            input: a.input + u.input,
            cached: a.cached + u.cached,
            output: a.output + u.output,
        })
    }
}

/// The message an entry gives the model: a turn's, or one that came on the way.
pub fn message(v: &Value) -> Option<&str> {
    match str_at(v, "/type")? {
        "user" => str_at(v, "/message/content"),
        "attachment" if str_at(v, "/attachment/type") == Some("queued_command") => str_at(v, "/attachment/prompt"),
        _ => None,
    }
}

/// The last text in an entry.
fn said(v: &Value) -> Option<&str> {
    let blocks = v.pointer("/message/content")?.as_array()?;
    blocks.iter().rev().filter_map(|b| str_at(b, "/text")).map(str::trim).find(|t| !t.is_empty())
}

/// Complete lines appended to the transcript since `offset` (which moves past them).
pub fn read_new(path: &Path, offset: &mut u64) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return vec![] };
    if f.seek(SeekFrom::Start(*offset)).is_err() {
        return vec![];
    }
    let mut buf = String::new();
    if f.read_to_string(&mut buf).is_err() {
        return vec![];
    }
    let Some(end) = buf.rfind('\n') else { return vec![] };
    *offset += end as u64 + 1;
    buf[..end].lines().filter(|l| !l.trim().is_empty()).map(String::from).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_run_is_read_from_its_entries() {
        let entry = |id: &str, output: i64, text: &str| {
            json!({"type":"assistant","message":{"id":id,"content":[{"type":"text","text":text}],"usage":{
                "input_tokens":2,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":output}}})
        };
        let mut seen = Seen::default();
        seen.entry(&json!({"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}));
        assert!(!seen.working);
        seen.entry(&json!({"type":"user","message":{"content":"hi"}}));
        assert!(seen.working);
        seen.entry(&entry("m1", 10, "**Reading** the code\nmore"));
        // the same response again, grown: counted once
        seen.entry(&entry("m1", 50, " "));
        seen.entry(&entry("m2", 5, ""));
        assert_eq!(seen.used(), Tokens { input: 204, cached: 2000, output: 55 });
        assert_eq!(seen.says.as_deref(), Some("Reading the code"));
        // (its last word is not progress)
        seen.says = None;
        let done = json!([{"type":"text","text":"done"}]);
        seen.entry(&json!({"type":"assistant","message":{"id":"m2","content":done,"stop_reason":"end_turn"}}));
        assert_eq!(seen.says, None);
        // an error it got over is not how it ended
        seen.entry(&json!({"type":"assistant","isApiErrorMessage":true,"message":{"content":[{"type":"text","text":"API Error: 529 "}]}}));
        assert_eq!(seen.error.as_ref().map(|e| &*e.why), Some("API Error: 529"));
        seen.entry(&entry("m3", 1, "done"));
        assert_eq!(seen.error, None);
    }

    #[test]
    fn transcript_lines_are_read_once_and_whole() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("t.jsonl");
        std::fs::write(&f, "{\"a\":1}\n{\"b\":2}\n{\"c\":").unwrap();
        let mut off = 0;
        assert_eq!(read_new(&f, &mut off), ["{\"a\":1}", "{\"b\":2}"]);
        assert!(read_new(&f, &mut off).is_empty());
        std::fs::write(&f, "{\"a\":1}\n{\"b\":2}\n{\"c\":3}\n").unwrap();
        assert_eq!(read_new(&f, &mut off), ["{\"c\":3}"]);
    }
}
