//! What rows mean, worked out from what is stored. No IO.

use std::path::Path;
use std::time::Duration;

use pulldown_cmark::{Event, Parser, Tag, TagEnd};

use crate::contract::{Ms, PostState, SessionState};

/// How often a wake-up is tried before its session counts as failed.
pub const TRIES: i64 = 2;

/// So many runs in a post without a word from the boss or a piece done, and no more start there.
pub const MOST_TURNS: i64 = 40;

/// What a failed run waits for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Again {
    /// The core ended before handing over the task. A new core can start it immediately.
    Unstarted,
    /// Nothing: it is tried once more, then the boss has to look at it.
    Once,
    /// The network, or the service.
    Away,
    /// The quota, which is there again at this time.
    Quota(Ms),
    /// The quota, and nobody said when it is there again.
    UsedUp,
}

/// How long to wait after the service was away so many times in a row.
pub fn pause(times: i64) -> Duration {
    const PAUSES: [u64; 6] = [5, 20, 60, 120, 300, 600];
    let n = usize::try_from(times.max(1) - 1).unwrap_or(0);
    Duration::from_secs(PAUSES[n.min(PAUSES.len() - 1)])
}

/// How long to wait after the quota was used up so many times in a row and nobody said until when. `None`: no
/// more, the boss has to look at it. Hourly while a window of five hours may pass, then every three hours for
/// a bit longer than a week, the longest that a plan's window lasts.
pub fn pause_used_up(times: i64) -> Option<Duration> {
    let hours = match times {
        ..=6 => 1,
        7..=70 => 3,
        _ => return None,
    };
    Some(Duration::from_secs(hours * 3600))
}

/// Who asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Who {
    Boss,
    /// A member in a post, by its session.
    Session(i64),
}

/// What a post's state comes from.
#[derive(Clone, Copy, Debug, Default)]
pub struct Stands {
    pub closed: bool,
    /// A question waits for the boss.
    pub asking: bool,
    /// The boss stopped it.
    pub stopped: bool,
    pub running: bool,
    /// Its work goes in once another post is through with the project's folder.
    pub waits: bool,
    /// Of the wake-ups that wait and may start; `None`: nothing waits.
    pub fewest_tries: Option<i64>,
    /// See [`MOST_TURNS`].
    pub turns: i64,
}

/// An open post is `Doing` only while somebody is at it or will be by themselves.
pub fn post_state(s: Stands) -> PostState {
    let goes_on = s.running || s.waits || s.fewest_tries.is_some_and(|n| n < TRIES) && s.turns < MOST_TURNS;
    match s {
        _ if s.asking => PostState::Asking,
        _ if s.closed => PostState::Done,
        _ if s.stopped || !goes_on => PostState::Halted,
        _ => PostState::Doing,
    }
}

/// `fewest_tries`: of the wake-ups that wait; `None`: nothing waits. `held`: the boss stopped what they are
/// about. `turns`: the post's, see [`MOST_TURNS`].
pub fn session_state(running: bool, fewest_tries: Option<i64>, held: bool, turns: i64) -> SessionState {
    match fewest_tries {
        _ if running => SessionState::Working,
        None => SessionState::Resting,
        Some(n) if n < TRIES && (held || turns >= MOST_TURNS) => SessionState::Halted,
        Some(n) if n < TRIES => SessionState::Queued,
        Some(_) => SessionState::Failed,
    }
}

/// The names written as `@name` in Markdown, outside code, each once and in lower case.
pub fn named(markdown: &str) -> Vec<String> {
    let (mut text, mut in_block) = (String::new(), false);
    for event in Parser::new(markdown) {
        match event {
            Event::Start(Tag::CodeBlock(_)) => in_block = true,
            Event::End(TagEnd::CodeBlock) => in_block = false,
            Event::Text(t) if !in_block => text.push_str(&t),
            // (markup inside a line does not end a word; what is between lines and in code does)
            Event::Start(Tag::Emphasis | Tag::Strong) | Event::End(TagEnd::Emphasis | TagEnd::Strong) => {}
            _ => text.push(' '),
        }
    }
    let mut names = Vec::new();
    let mut before = ' ';
    for (at, c) in text.char_indices() {
        // (not in an address: `me@home`)
        if c == '@' && !before.is_ascii_alphanumeric() {
            let rest = &text[at + 1..];
            let end = rest.find(|c: char| !is_name_char(c)).unwrap_or(rest.len());
            let name = rest[..end].trim_end_matches('-').to_ascii_lowercase();
            if !name.is_empty() && !names.contains(&name) {
                names.push(name);
            }
        }
        before = c;
    }
    names
}

fn is_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-'
}

/// Whether a member can be called this: one lowercase word that `@name` finds.
pub fn is_name(s: &str) -> bool {
    s.len() <= 24
        && s.starts_with(|c: char| c.is_ascii_lowercase())
        && !s.ends_with('-')
        && s.chars().all(|c| is_name_char(c) && !c.is_ascii_uppercase())
        && s != "boss"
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

/// The forms of members' portraits (`wheel` is the boss).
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

/// A new member's form: one that few of those there have.
pub fn free_form(there: &[&str]) -> &'static str {
    FORMS.iter().min_by_key(|f| there.iter().filter(|t| *t == *f).count()).copied().unwrap_or("coil")
}

/// A moderator's name and the form of its portrait, by its post's number.
pub fn moderator_look(n: i64) -> (&'static str, &'static str) {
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
    fn pauses_grow_to_ten_minutes() {
        assert_eq!([0, 1, 2, 6, 99].map(|n| pause(n).as_secs()), [5, 5, 20, 600, 600]);
    }

    #[test]
    fn states() {
        assert_eq!(session_state(true, Some(0), true, 40), SessionState::Working);
        assert_eq!(session_state(false, None, true, 40), SessionState::Resting);
        assert_eq!(session_state(false, Some(1), false, 39), SessionState::Queued);
        assert_eq!(session_state(false, Some(1), false, 40), SessionState::Halted);
        assert_eq!(session_state(false, Some(1), true, 0), SessionState::Halted);
        assert_eq!(session_state(false, Some(2), false, 40), SessionState::Failed);
        let queued = Stands { fewest_tries: Some(1), turns: 39, ..Stands::default() };
        for (stands, state) in [
            (Stands::default(), PostState::Halted),
            (queued, PostState::Doing),
            (Stands { turns: 40, ..queued }, PostState::Halted),
            (Stands { turns: 40, running: true, ..queued }, PostState::Doing),
            (Stands { fewest_tries: Some(2), ..queued }, PostState::Halted),
            (Stands { stopped: true, running: true, ..queued }, PostState::Halted),
            (Stands { asking: true, stopped: true, ..queued }, PostState::Asking),
            (Stands { closed: true, ..queued }, PostState::Done),
        ] {
            assert_eq!(post_state(stands), state, "{stands:?}");
        }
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
    fn who_is_named() {
        assert_eq!(named("@kai 请看，@Mira也看。**@rex**, (@kai) @boss"), ["kai", "mira", "rex", "boss"]);
        assert_eq!(named("me@home.org `@kai` @\n\n```\n@mira\n```\n@types/node @a-b- x"), ["types", "a-b"]);
        assert!(is_name("kai") && is_name("a-1"));
        assert!(!["", "Kai", "two words", "1st", "boss", "a-", "小明"].iter().any(|n| is_name(n)));
        assert_eq!(free_form(&["coil", "twist", "coil"]), "beads");
    }

    #[test]
    fn a_moderator_never_looks_like_the_boss() {
        assert_eq!(moderator_look(1), ("vic", "coil"));
        assert!((1..500).all(|n| moderator_look(n).1 != "wheel"));
    }
}
