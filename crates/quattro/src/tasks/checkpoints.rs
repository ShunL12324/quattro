//! What people see of a task at first sight, read out of its text: its outcome (`Outcome: …`) and its
//! checkpoints (`- [ ] …`). The text is the only place they are written; beside it the store keeps
//! when each checkpoint was met. A thread's goal says its outcome the same way.

use std::collections::BTreeMap;
use std::ops::Range;

use anyhow::{Result, bail};

use crate::model::{Card, Checkpoint};

/// When each checkpoint met was met, by its text.
pub type Ticks = BTreeMap<String, String>;

/// A goal of one line up to this long (in characters) is its own outcome.
const SHORT_GOAL: usize = 200;

/// Where each line of a text is, without its line end; not those in code blocks.
fn lines(text: &str) -> Vec<Range<usize>> {
    let mut out = vec![];
    let mut fence: Option<(char, usize)> = None;
    let mut at = 0;
    for whole in text.split_inclusive('\n') {
        let line = whole.trim_end_matches(['\r', '\n']);
        let (from, t) = (at, line.trim_start());
        at += whole.len();
        let mark = t.chars().next().filter(|c| "`~".contains(*c));
        let rest = mark.map_or(t, |c| t.trim_start_matches(c));
        let run = t.len() - rest.len();
        match fence {
            // (closed by a line of the same mark, at least as many)
            Some((c, long)) if mark == Some(c) && run >= long && rest.trim().is_empty() => fence = None,
            Some(_) => {}
            None if run >= 3 => fence = mark.map(|c| (c, run)),
            None => out.push(from..from + line.len()),
        }
    }
    out
}

/// A checkpoint's line: where its mark (` ` or `x`) is in the text, whether it is met, what it says.
fn boxes(text: &str) -> Vec<(usize, bool, &str)> {
    let of = |r: Range<usize>| {
        let line = text.get(r.clone())?;
        let t = line.trim_start();
        let rest = ["- [", "* [", "+ ["].iter().find_map(|b| t.strip_prefix(b))?;
        let (done, after) = match rest.strip_prefix(' ') {
            Some(after) => (false, after),
            None => (true, rest.strip_prefix(['x', 'X'])?),
        };
        let says = after.strip_prefix(']').filter(|s| s.starts_with([' ', '\t']))?.trim();
        (!says.is_empty()).then_some((r.end - rest.len(), done, says))
    };
    lines(text).into_iter().filter_map(of).collect()
}

/// The first `Outcome: …` line of a text.
pub fn outcome(text: &str) -> Option<String> {
    lines(text).into_iter().find_map(|r| {
        let line = text.get(r)?.replace("**", "");
        let (label, says) = line.split_once(':')?;
        let says = says.trim();
        (label.trim().eq_ignore_ascii_case("outcome") && !says.is_empty()).then(|| says.to_string())
    })
}

/// A thread's: the line in its goal, or the goal itself while that is one short line.
pub fn of_goal(goal: &str) -> Option<String> {
    let goal = goal.trim();
    let short = !goal.is_empty() && !goal.contains('\n') && goal.chars().count() <= SHORT_GOAL;
    outcome(goal).or_else(|| short.then(|| goal.to_string()))
}

pub fn checkpoints(text: &str, ticks: &Ticks) -> Vec<Checkpoint> {
    let point = |(_, done, says): (usize, bool, &str)| Checkpoint {
        text: says.into(),
        done,
        at: ticks.get(says).filter(|_| done).cloned(),
    };
    boxes(text).into_iter().map(point).collect()
}

/// The checkpoints as `quattro tick` counts them, a line for each.
pub fn numbered(points: &[Checkpoint]) -> Vec<String> {
    let line = |(i, p): (usize, &Checkpoint)| format!("{}. [{}] {}", i + 1, if p.done { 'x' } else { ' ' }, p.text);
    points.iter().enumerate().map(line).collect()
}

fn mark(text: &str, met: impl Fn(usize, bool, &str) -> bool) -> String {
    let mut out = text.to_string();
    for (i, (at, done, says)) in boxes(text).into_iter().enumerate() {
        let now = met(i, done, says);
        if now != done {
            out.replace_range(at..at + 1, if now { "x" } else { " " });
        }
    }
    out
}

/// A text written again keeps what was met: a checkpoint that says the same as before stays ticked.
pub fn keep(before: &[Checkpoint], text: &str) -> String {
    mark(text, |_, done, says| done || before.iter().any(|p| p.done && p.text == says))
}

/// When the checkpoints of `text` were met: as before, and now for those met since.
pub fn ticks(before: &[Checkpoint], text: &str, now: &str) -> Ticks {
    let since = |says: &str| before.iter().find(|p| p.done && p.text == says).map(|p| p.at.clone());
    let met = boxes(text).into_iter().filter(|(_, done, _)| *done);
    // (one met at a time nobody kept stays so)
    met.filter_map(|(_, _, says)| Some((says.to_string(), since(says).unwrap_or_else(|| Some(now.into()))?))).collect()
}

/// What `quattro tick` does.
#[derive(Default, Clone, Debug, serde::Deserialize)]
pub struct Tick {
    /// Which checkpoints, counted from 1.
    #[serde(default)]
    pub points: Vec<usize>,
    /// They are not met after all.
    #[serde(default)]
    pub off: bool,
    /// One more checkpoint.
    pub add: Option<String>,
}

impl Tick {
    pub fn is_empty(&self) -> bool {
        self.points.is_empty() && self.add.is_none()
    }

    /// The card's text with it done.
    pub fn apply(&self, card: &Card) -> Result<String> {
        let points = &card.checkpoints;
        if let Some(n) = self.points.iter().find(|n| **n == 0 || **n > points.len()) {
            let has = match points.len() {
                0 => "has no checkpoints (`quattro tick --add \"…\"` adds one)".into(),
                _ => format!("has these checkpoints:\n  {}", numbered(points).join("\n  ")),
            };
            bail!("there is no checkpoint {n}: #card-{} {has}", card.id);
        }
        let mut text = mark(&card.body, |i, done, _| if self.points.contains(&(i + 1)) { !self.off } else { done });
        if let Some(add) = &self.add {
            let add = add.split_whitespace().collect::<Vec<_>>().join(" ");
            if add.is_empty() {
                bail!("say what the new checkpoint is");
            }
            text = with(&text, &add);
        }
        Ok(text)
    }
}

/// One more checkpoint, below the last one or at the end.
fn with(text: &str, says: &str) -> String {
    let last = boxes(text).last().map(|b| b.0);
    let Some(line) = lines(text).into_iter().find(|r| last.is_some_and(|at| r.contains(&at))) else {
        let text = text.trim_end();
        return format!("{text}{}- [ ] {says}", if text.is_empty() { "" } else { "\n\n" });
    };
    let (before, after) = text.split_at(line.end);
    let own = before.rsplit('\n').next().unwrap_or_default();
    let indent = own.strip_suffix(own.trim_start()).unwrap_or_default();
    format!("{before}\n{indent}- [ ] {says}{after}")
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str = "Outcome: The view shows real tasks.\r\n- [ ] It reads the tasks\r\n  * [x] A stuck one looks stuck\r\n\
                        \r\n```\r\nOutcome: no\r\n- [ ] an example\r\n```\r\n- [ ]\r\n- [y] no\r\n- [ ](link)\r\nGoal: more";

    fn said(text: &str) -> Vec<String> {
        numbered(&checkpoints(text, &Ticks::new()))
    }

    #[test]
    fn they_are_read_out_of_the_text() {
        assert_eq!(outcome(TEXT).as_deref(), Some("The view shows real tasks."));
        assert_eq!(said(TEXT), ["1. [ ] It reads the tasks", "2. [x] A stuck one looks stuck"]);
        assert_eq!(outcome("Goal: x\n**Outcome:** It is: right").as_deref(), Some("It is: right"));
        for none in ["", "Outcome:", "The outcome: x", "````\n```\nOutcome: x\n````", "~~~\nOutcome: x"] {
            assert_eq!(outcome(none), None, "{none}");
        }
    }

    #[test]
    fn a_short_goal_is_its_own_outcome() {
        assert_eq!(of_goal(" It is right.\n").as_deref(), Some("It is right."));
        assert_eq!(of_goal(&"\u{e9}".repeat(SHORT_GOAL)).map(|g| g.chars().count()), Some(SHORT_GOAL));
        assert_eq!(of_goal(&"x".repeat(SHORT_GOAL + 1)), None);
        assert_eq!(of_goal("One.\nTwo."), None, "no guess");
        assert_eq!(of_goal("One.\nOutcome: Two.").as_deref(), Some("Two."));
        assert_eq!(of_goal(""), None);
    }

    #[test]
    fn a_text_written_again_keeps_its_ticks() {
        let at = Ticks::from([("a".to_string(), "then".to_string())]);
        let before = checkpoints("- [x] a\n- [ ] b\n- [x] old", &at);
        let text = keep(&before, "New\n- [ ] b\n- [ ] a\n- [ ] a, but more\n- [x] c\n- [ ] old");
        assert_eq!(text, "New\n- [ ] b\n- [x] a\n- [ ] a, but more\n- [x] c\n- [x] old");
        let ticks = ticks(&before, &text, "now");
        assert_eq!(ticks, Ticks::from([("a".into(), "then".into()), ("c".into(), "now".into())]));
    }

    #[test]
    fn one_more_goes_below_the_last() {
        assert_eq!(with("- [ ] a\n  - [x] b\nend\n", "c"), "- [ ] a\n  - [x] b\n  - [ ] c\nend\n");
        assert_eq!(with("Goal\n", "c"), "Goal\n\n- [ ] c");
        assert_eq!(with("", "c"), "- [ ] c");
    }
}
