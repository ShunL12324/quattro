//! When a turn goes in circles: the member's memory fills up and is summed up, it opens its task
//! again and goes back to the same files, and so on. What gives it away is that the same things come
//! round about as often as the task, while no file changes. (Opening the task a few times, or going
//! back to one report, is what a long review does too.)

use std::collections::HashMap;
use std::time::SystemTime;

/// How often a task is opened before it is looked at as a circle …
pub const OPENS: usize = 5;
/// … and how many other things must have come round with it. (Of 940 recorded turns, the four that went
/// in circles had 15 to 24 by then, the longest review 6.)
pub const SAME: usize = 10;

/// A circle, as counted since a file last changed.
#[derive(Debug, Clone, PartialEq)]
pub struct Circle {
    pub card: i64,
    pub opens: usize,
    /// What the turn went back to, most often first.
    pub same: Vec<String>,
    pub since: SystemTime,
}

/// The steps of one turn since a file last changed.
#[derive(Default)]
pub struct Count {
    since: Option<SystemTime>,
    opens: HashMap<i64, usize>,
    /// The rounds so far: how often any task was opened.
    round: usize,
    /// Rounds in which a thing was read or run, and the last of them.
    seen: HashMap<String, (usize, usize)>,
}

impl Count {
    /// A step that changes no file. Gives a circle when this step closes one more round of it.
    pub fn step(&mut self, target: &str) -> Option<Circle> {
        let since = *self.since.get_or_insert_with(SystemTime::now);
        let opened = opened(target);
        if opened.is_empty() {
            // (its own talk with Quattro, such as reading messages, is no work it repeats)
            if !target.is_empty() && !target.contains("quattro ") {
                let (rounds, last) = self.seen.entry(plain(target)).or_insert((0, usize::MAX));
                if *last != self.round {
                    (*rounds, *last) = (*rounds + 1, self.round);
                }
            }
            return None;
        }
        self.round += 1;
        let mut found = None;
        for card in opened {
            let opens = self.opens.entry(card).or_default();
            *opens += 1;
            if *opens < OPENS {
                continue;
            }
            // (between its openings lie `opens - 1` rounds: one of them may have gone another way)
            let mut same: Vec<_> = self.seen.iter().filter(|(_, (n, _))| *n + 2 >= *opens).collect();
            if same.len() >= SAME {
                same.sort_by_key(|(what, (n, _))| (std::cmp::Reverse(*n), what.as_str()));
                let same = same.into_iter().map(|(what, _)| what.clone()).collect();
                found = Some(Circle { card, opens: *opens, same, since });
            }
        }
        found
    }

    /// A file changed: the turn gets on.
    pub fn changed(&mut self) {
        *self = Self::default();
    }
}

/// A path, or a command with paths, in one spelling: some models write `C:\a` and `c:/a` in one turn.
pub fn plain(text: &str) -> String {
    let text = text.replace('\\', "/");
    if cfg!(windows) { text.to_lowercase() } else { text }
}

/// The tasks a command opens (`quattro [--group G] card show 12`), each once.
fn opened(command: &str) -> Vec<i64> {
    let words: Vec<&str> = command.split_whitespace().collect();
    let mut cards = vec![];
    for (i, word) in words.iter().enumerate() {
        let name = word.trim_end_matches(['"', '\'']);
        if !name.strip_suffix(".exe").unwrap_or(name).ends_with("quattro") {
            continue;
        }
        let rest = match &words[i + 1..] {
            ["-g" | "--group", _, rest @ ..] => rest,
            [group, rest @ ..] if group.starts_with("--group=") => rest,
            rest => rest,
        };
        let ["card", "show", rest @ ..] = rest else { continue };
        for word in rest {
            let id = word.trim_start_matches(['#', '"', '\'']);
            let digits = id.trim_end_matches(|c: char| !c.is_ascii_digit());
            let Ok(card) = digits.parse() else { break };
            if !cards.contains(&card) {
                cards.push(card);
            }
            if digits != id {
                break; // `12;` or `12"`: the command ends here
            }
        }
    }
    cards
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Rounds of opening the task and then doing `work`; the round it is found in.
    fn rounds(n: usize, work: impl Fn(&mut Count, usize)) -> Option<(usize, Circle)> {
        let mut count = Count::default();
        (1..=n).find_map(|i| {
            let found = count.step("quattro card show 12");
            work(&mut count, i);
            found.map(|c| (i, c))
        })
    }

    fn read(count: &mut Count, files: &[&str]) {
        for f in files {
            assert_eq!(count.step(f), None);
        }
    }

    /// Ten things that come round, and one that is new.
    fn again(count: &mut Count, i: usize) {
        (0..SAME).for_each(|n| read(count, &[&format!("same{n}.rs")]));
        read(count, &[&format!("new{i}.rs")]);
    }

    #[test]
    fn the_same_things_with_each_opening_are_a_circle() {
        let (round, circle) = rounds(9, again).unwrap();
        assert_eq!((round, circle.card, circle.opens, circle.same.len()), (OPENS, 12, OPENS, SAME));
        assert!(circle.same.iter().all(|f| f.starts_with("same")), "{circle:?}");
        // one round went another way
        let (round, _) = rounds(9, |c, i| if i == 2 { read(c, &["other.rs"]) } else { again(c, i) }).unwrap();
        assert_eq!(round, OPENS);
    }

    #[test]
    fn a_path_written_in_two_ways_is_one_thing() {
        let mixed = |c: &mut Count, i: usize| {
            let dir = if i.is_multiple_of(2) { r"C:\Work\src\" } else { "C:/Work/src/" };
            (0..SAME).for_each(|n| read(c, &[&format!("{dir}{n}.rs")]));
        };
        let (round, circle) = rounds(9, mixed).unwrap();
        assert_eq!((round, circle.same.len()), (OPENS, SAME));
    }

    #[test]
    fn work_that_gets_on_is_none() {
        // a long review: the task again and again, a few reports, always other files
        let review = |c: &mut Count, i: usize| {
            read(c, &["report.md", "notes.md", "plan.md"]);
            (0..SAME).for_each(|n| read(c, &[&format!("{i}-{n}.rs")]));
        };
        assert_eq!(rounds(20, review), None);
        // the same files, but one of them changes now and then
        let edits = |c: &mut Count, i: usize| {
            again(c, i);
            if i.is_multiple_of(4) {
                c.changed();
            }
        };
        assert_eq!(rounds(20, edits), None);
        // files looked at many times within one round
        assert_eq!(
            rounds(20, |c, i| if i == 1 {
                (0..30).for_each(|_| again(c, 0));
            }),
            None
        );
        // its talk with Quattro, however often
        assert_eq!(rounds(20, |c, _| (0..20).for_each(|n| read(c, &[&format!("quattro read --before {n}")]))), None);
    }

    #[test]
    fn which_tasks_a_command_opens() {
        for (command, cards) in [
            ("quattro card show 12", vec![12]),
            ("quattro card show #12 13 | head -40", vec![12, 13]),
            ("cd x && \"C:/bin/quattro.exe\" --group 3 card show 12; quattro -g 3 card show 14", vec![12, 14]),
            ("bash -lc 'quattro --group=3 card show 12'", vec![12]),
            ("quattro card move 12 doing", vec![]),
            ("quattro card show", vec![]),
            ("cat card show 12", vec![]),
        ] {
            assert_eq!(opened(command), cards, "{command}");
        }
    }
}
