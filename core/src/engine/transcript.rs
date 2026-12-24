//! Claude Code's transcript of a conversation (`<config>/projects/<dir>/<session>.jsonl`): what a
//! run did, said and used.

use std::collections::HashMap;
use std::path::Path;

use serde_json::Value;

use super::Ran;
use super::fault::Fault;
use crate::contract::{Ms, Tokens};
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
    /// Commands that speak of a commit and are not answered yet, by the tool's call.
    running: HashMap<String, (String, Ms)>,
    /// Those that are, not taken yet.
    pub ran: Vec<Ran>,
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
                self.commands(v);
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
                self.answers(v);
            }
            // Quattro ended it after its last command
            Some("attachment") if str_at(v, "/attachment/type") == Some("hook_stopped_continuation") => {
                self.ended = true;
            }
            _ => {}
        }
    }

    fn commands(&mut self, v: &Value) {
        let Some(from) = str_at(v, "/timestamp").and_then(ms) else { return };
        for block in v.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
            if let (Some(id), Some(command)) = (str_at(block, "/id"), str_at(block, "/input/command"))
                && command.contains("commit")
            {
                self.running.insert(id.into(), (command.into(), from));
            }
        }
    }

    fn answers(&mut self, v: &Value) {
        let Some(to) = str_at(v, "/timestamp").and_then(ms) else { return };
        for block in v.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
            if let Some((command, from)) = str_at(block, "/tool_use_id").and_then(|id| self.running.remove(id)) {
                let answer = match block.get("content") {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                    None => String::new(),
                };
                self.ran.push(Ran { command, answer, from, to });
            }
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

/// A time as transcripts write it: `2026-12-23T20:06:38.695Z`.
pub fn ms(time: &str) -> Option<Ms> {
    let (date, clock) = time.strip_suffix('Z')?.split_once('T')?;
    let whole = |s: &str| s.parse::<i64>().ok();
    let mut date = date.splitn(3, '-').map(whole);
    let (y, m, d) = (date.next()??, date.next()??, date.next()??);
    let (clock, part) = clock.split_once('.').unwrap_or((clock, "0"));
    let mut clock = clock.splitn(3, ':').map(whole);
    let seconds = clock.next()?? * 3600 + clock.next()?? * 60 + clock.next()??;
    let part = whole(&format!("{part:0<3}")[..3])?;
    // (days since 1970, with years that begin in March)
    let (y, m) = if m > 2 { (y, m - 3) } else { (y - 1, m + 9) };
    let days = 365 * y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400) + (153 * m + 2) / 5 + d - 1 - 719_468;
    Some(Ms((days * 86_400 + seconds) * 1000 + part))
}

/// The message an entry gives the model: a turn's, or one that came on the way.
pub fn message(v: &Value) -> Option<&str> {
    match str_at(v, "/type")? {
        "user" => str_at(v, "/message/content"),
        "attachment" if str_at(v, "/attachment/type") == Some("queued_command") => str_at(v, "/attachment/prompt"),
        _ => None,
    }
}

/// A message that came into the session's queue: the model has it later.
pub fn queued(v: &Value) -> Option<&str> {
    let came = str_at(v, "/type") == Some("queue-operation") && str_at(v, "/operation") == Some("enqueue");
    str_at(v, "/content").filter(|_| came)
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
        // ended after a command, and woken again
        seen.entry(&json!({"type":"user","message":{"content":[{"type":"tool_result","content":"solved"}]}}));
        assert!(!seen.ended);
        seen.entry(&json!({"type":"attachment","attachment":{"type":"hook_stopped_continuation","message":"done"}}));
        assert!(seen.ended);
        seen.entry(&json!({"type":"user","message":{"content":"one more thing"}}));
        assert!(!seen.ended);
    }

    #[test]
    fn commands_that_commit_are_told_with_their_answers() {
        let mut seen = Seen::default();
        let call =
            |id: &str, command: &str| json!({"type":"tool_use","id":id,"name":"Bash","input":{"command":command}});
        seen.entry(&json!({"type":"assistant","timestamp":"2026-12-23T20:06:38.695Z","message":{"id":"m","content":[
            call("a", "ls"), call("b", "git commit -m 'Fix it'")]}}));
        assert!(seen.ran.is_empty());
        seen.entry(&json!({"type":"user","timestamp":"2026-12-23T20:06:41Z","message":{"content":[
            {"type":"tool_result","tool_use_id":"a","content":"x"},
            {"type":"tool_result","tool_use_id":"b","content":[{"type":"text","text":"[main 61bd616] Fix it"}]}]}}));
        let [ran] = &seen.ran[..] else { panic!("{:?}", seen.ran) };
        assert_eq!((ran.from, ran.to), (Ms(1_798_056_398_695), Ms(1_798_056_401_000)));
        assert!(ran.command.contains("Fix it") && ran.answer.contains("61bd616"));
        assert_eq!(ms("2024-02-29T00:00:00.5Z"), Some(Ms(1_709_164_800_500)));
        assert_eq!((ms("1970-01-01T00:00:00Z"), ms("yesterday")), (Some(Ms(0)), None));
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
