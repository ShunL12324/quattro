//! What an Antigravity turn used. agy says it with every model call (the running total of the prompt it
//! works on) and once more as it answers the prompt. A turn has several prompts when messages come on the
//! way, and each counts from zero, so a turn's use is the sum over its prompts. Older versions of agy say
//! it only in the answer, or not at all.

use std::collections::HashSet;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::str_at;
use crate::app::App;
use crate::model::{TokenReport, Usage};

/// A turn's use so far.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Count {
    /// The prompts before the present one.
    before: Usage,
    prompt: Usage,
    /// The last line counted: another daemon reads some again.
    line: i64,
    /// The updates counted: a daemon that follows the turn on logs some again.
    #[serde(skip)]
    seen: HashSet<String>,
    pub model: Option<String>,
}

impl Count {
    pub fn on(model: Option<String>) -> Self {
        Self { model, ..Self::default() }
    }

    fn sum(&self) -> Usage {
        let mut sum = self.before;
        sum.add(&self.prompt);
        sum
    }

    /// Line `n`, a `usage_update`.
    pub fn call(&mut self, n: i64, update: &Value) {
        let Some(total) = usage(&update["_meta"]["antigravity"]["turnUsage"]) else { return };
        if n <= self.line || !self.seen.insert(update.to_string()) {
            return;
        }
        self.line = n;
        // `used` is this call alone: when it is all there is, a prompt begins
        if update["used"].as_i64() == Some(total.total()) && total != self.prompt {
            self.before = self.sum();
            self.prompt = Usage::default();
        }
        self.grow(total);
    }

    /// The answer to the present prompt.
    pub fn answer(&mut self, answer: &Value) {
        if let Some(total) = usage(&answer["usage"]) {
            self.grow(total);
        }
    }

    fn grow(&mut self, total: Usage) {
        self.prompt.add(&total.since(&self.prompt));
    }

    /// `None` while there is nothing to report.
    pub fn report(&self) -> Option<TokenReport<'_>> {
        let total = self.sum();
        (!total.is_zero()).then_some(TokenReport { counter: "turn", total, first: total, model: self.model.as_deref() })
    }

    /// The same from a turn's log. Messages stand in it as they are, and one can quote lines of a log: only
    /// what goes on from the count so far is a count.
    pub fn logged(log: &Path) -> std::io::Result<Self> {
        let mut count = Self::default();
        let mut session = None;
        let mut answer = Value::Null;
        for line in BufReader::new(std::fs::File::open(log)?).split(b'\n') {
            let line = line?;
            if let Some(v) = line.strip_prefix(b"--- answer --- ") {
                answer = serde_json::from_slice(v).unwrap_or_default();
            } else if count.model.is_none()
                && let Some(model) = line.strip_prefix(b"--- agy: on ")
            {
                let model = String::from_utf8_lossy(model);
                count.model = model.trim_end().strip_suffix(" ---").map(String::from);
            } else if line.starts_with(b"{")
                && let Ok(v) = serde_json::from_slice::<Value>(&line)
                && let Some(id) = str_at(&v, "/params/sessionId")
                && session.get_or_insert_with(|| id.to_string()) == id
                && str_at(&v, "/params/update/sessionUpdate") == Some("usage_update")
            {
                let update = &v["params"]["update"];
                let total = usage(&update["_meta"]["antigravity"]["turnUsage"]).map(|u| u.total());
                let used = update["used"].as_i64();
                if total.is_some() && (total == used || total == used.map(|u| count.prompt.total() + u)) {
                    count.call(count.line + 1, update);
                }
            }
        }
        // (an agy that says it with every call only repeats it here)
        if count.report().is_none() {
            count.answer(&answer);
        }
        // (another daemon's lines have numbers of their own)
        count.line = 0;
        Ok(count)
    }
}

/// agy's names for it. (Its `thoughtTokens` are in `outputTokens`.)
fn usage(v: &Value) -> Option<Usage> {
    let n = |k: &str| v[k].as_i64().unwrap_or(0);
    let u = Usage {
        input: n("inputTokens"),
        cache_read: n("cachedReadTokens"),
        cache_write: n("cachedWriteTokens"),
        output: n("outputTokens"),
    };
    (!u.is_zero()).then_some(u)
}

/// Earlier versions did not count Antigravity's turns: counts them from their logs, once.
pub fn fill(app: &Arc<App>) {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let filled = (|| -> anyhow::Result<()> {
            let turns = app.db().turns_to_fill()?;
            for &id in &turns {
                // (one without a log stays as it is: not reported)
                let Ok(count) = Count::logged(&app.runs_dir().join(id.to_string()).join("output.log")) else {
                    continue;
                };
                if let Some(report) = count.report() {
                    app.db().fill_tokens(id, report.total, report.model)?;
                }
            }
            app.db().tokens_filled()
        })();
        if let Err(e) = filled {
            eprintln!("quattro: counting Antigravity's earlier turns: {e:#}");
        }
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn call(used: i64, [input, read, output]: [i64; 3]) -> Value {
        json!({ "sessionUpdate": "usage_update", "used": used, "size": 1000, "_meta": { "antigravity": { "turnUsage": {
            "inputTokens": input, "cachedReadTokens": read, "cachedWriteTokens": 0, "outputTokens": output,
            "thoughtTokens": 1, "totalTokens": input + read + output } } } })
    }

    fn used(input: i64, cache_read: i64, output: i64) -> Usage {
        Usage { input, cache_read, cache_write: 0, output }
    }

    #[test]
    fn a_turn_is_the_sum_of_its_prompts() {
        let mut c = Count::on(Some("m".into()));
        assert!(c.report().is_none());
        let calls = [
            call(100, [90, 0, 10]),
            call(120, [100, 100, 20]),
            // a message on the way: from zero, and this once with more than all before it
            call(300, [50, 240, 10]),
            call(310, [60, 530, 20]),
        ];
        for (n, u) in (1..).zip(&calls) {
            c.call(n, u);
        }
        c.answer(&json!({ "usage": { "inputTokens": 60, "cachedReadTokens": 530, "outputTokens": 20 } }));
        let r = c.report().unwrap();
        assert_eq!((r.total, r.model), (used(160, 630, 40), Some("m")));
        // another daemon reads some lines again, in the middle of them a prompt's first
        for (n, u) in (1..).zip(&calls).skip(1) {
            c.call(n, u);
        }
        assert_eq!(c.report().unwrap().total, used(160, 630, 40));
        // agy as it was before, and a context size alone
        let mut old = Count::default();
        old.call(1, &json!({ "sessionUpdate": "usage_update", "used": 100, "size": 1000 }));
        assert!(old.report().is_none());
        old.answer(&json!({ "usage": { "inputTokens": 7, "outputTokens": 3 } }));
        assert_eq!(old.report().unwrap().total, used(7, 0, 3));
    }

    #[test]
    fn a_log_gives_what_the_turn_counted() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("output.log");
        let line = |u: Value| json!({ "method": "session/update", "params": { "sessionId": "s", "update": u } });
        let (a, b, c) = (line(call(100, [90, 0, 10])), line(call(120, [100, 100, 20])), line(call(50, [40, 0, 10])));
        let answer = json!({ "stopReason": "end_turn", "usage": { "inputTokens": 40, "outputTokens": 10 } });
        let quoted = line(call(1, [7000, 0, 7000]));
        let mut other = line(call(900, [800, 0, 100]));
        other["params"]["sessionId"] = "another".into();
        let huge = json!({ "usage": { "inputTokens": 8000 } });
        let text = format!(
            "--- agy: on gemini-x-high ---\n{a}\n{b}\n--- agy: followed on by another daemon ---\n{a}\n{b}\n\
             --- live input ---\nwhat is this?\n{quoted}\n{other}\n--- agy: on y ---\n--- answer --- {huge}\n\
             {c}\n--- answer --- {answer}\n{}",
            a.to_string().split_at(90).0
        );
        std::fs::write(&log, text).unwrap();
        let mut count = Count::logged(&log).unwrap();
        // this daemon reads the last lines again
        count.call(1, &a["params"]["update"]);
        count.call(2, &c["params"]["update"]);
        let r = count.report().unwrap();
        assert_eq!((r.total, r.model), (used(140, 100, 30), Some("gemini-x-high")));
        std::fs::write(&log, "--- agy: a new session ---\n--- answer --- {\"stopReason\":\"end_turn\"}\n").unwrap();
        assert!(Count::logged(&log).unwrap().report().is_none());
        assert!(Count::logged(&dir.path().join("none")).is_err());
    }
}
