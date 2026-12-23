//! What rows mean, worked out from what is stored. No IO.

use std::path::Path;

use pulldown_cmark::{Event, Parser, TagEnd};

use crate::contract::{Ms, PostState, SessionState};

/// How often a wake-up is tried before its session counts as failed.
pub const TRIES: i64 = 2;

/// Who asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Who {
    Boss,
    /// A member in a post, by its session.
    Session(i64),
}

pub fn post_state(closed_at: Option<Ms>) -> PostState {
    if closed_at.is_some() { PostState::Done } else { PostState::Doing }
}

/// `fewest_tries`: of the wake-ups that wait; `None`: nothing waits.
pub fn session_state(running: bool, fewest_tries: Option<i64>) -> SessionState {
    match fewest_tries {
        _ if running => SessionState::Working,
        None => SessionState::Resting,
        Some(n) if n < TRIES => SessionState::Queued,
        Some(_) => SessionState::Failed,
    }
}

/// The first line of Markdown as plain text, cut to `max` characters.
pub fn plain_line(markdown: &str, max: usize) -> String {
    let mut line = String::new();
    for event in Parser::new(markdown) {
        match event {
            Event::Text(t) | Event::Code(t) => line.push_str(&t),
            // (a code block's text holds its line breaks)
            Event::SoftBreak | Event::HardBreak => break,
            Event::End(TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::Item | TagEnd::CodeBlock)
                if !line.trim().is_empty() =>
            {
                break;
            }
            _ => {}
        }
    }
    first_line(if line.trim().is_empty() { markdown } else { &line }, max)
}

/// The first line that is not blank, cut to `max` characters.
pub fn first_line(text: &str, max: usize) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    if line.chars().count() <= max {
        return line.to_string();
    }
    line.chars().take(max).chain(['…']).collect()
}

/// A real path as people write it (Windows gives `\\?\C:\work`, a share `\\?\UNC\host\share`).
pub fn plain_path(real: &Path) -> String {
    let s = real.to_string_lossy();
    match s.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => s.strip_prefix(r"\\?\").unwrap_or(&s).to_string(),
    }
}

/// A moderator's name and the form of its portrait, by its post's number.
pub fn moderator_look(n: i64) -> (&'static str, &'static str) {
    // (`wheel` is the boss)
    const FORMS: [&str; 13] = [
        "coil",
        "twist",
        "beads",
        "cross",
        "drop",
        "heart",
        "eight",
        "band",
        "chain",
        "frame",
        "petals",
        "ruffle",
        "propeller",
    ];
    const NAMES: [&str; 32] = [
        "vic", "nova", "otto", "june", "remy", "lumi", "pip", "ada", "finn", "cleo", "hugo", "isla", "jude", "lena",
        "milo", "nell", "owen", "pia", "quin", "rosa", "seth", "tilda", "uma", "vera", "wren", "yara", "zeno", "abel",
        "bea", "cyrus", "dora", "elio",
    ];
    let at = |len: usize| usize::try_from(n.max(1) - 1).unwrap_or(0) % len;
    (NAMES[at(NAMES.len())], FORMS[at(FORMS.len())])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states() {
        assert_eq!(session_state(true, Some(0)), SessionState::Working);
        assert_eq!(session_state(false, None), SessionState::Resting);
        assert_eq!(session_state(false, Some(1)), SessionState::Queued);
        assert_eq!(session_state(false, Some(2)), SessionState::Failed);
        assert_eq!(post_state(Some(Ms(1))), PostState::Done);
    }

    #[test]
    fn a_line_is_plain() {
        assert_eq!(plain_line("## Yes, **8000** `chars`\n\nmore", 99), "Yes, 8000 chars");
        assert_eq!(plain_line("- one\n- two", 99), "one");
        assert_eq!(plain_line("first\nsecond", 99), "first");
        assert_eq!(plain_line("```\nlet a;\nlet b;\n```", 99), "let a;");
        assert_eq!(plain_line("能发多少字", 3), "能发多…");
    }

    #[test]
    fn a_moderator_never_looks_like_the_boss() {
        assert_eq!(moderator_look(1), ("vic", "coil"));
        assert!((1..500).all(|n| moderator_look(n).1 != "wheel"));
    }
}
