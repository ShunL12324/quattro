//! Task state shared by storage, scheduling, the API and the command line.

pub mod checkpoints;

use crate::words::words;

/// A card id as written anywhere: `12`, `#12`, `card-12`, `#card-12`.
pub(crate) fn card_id(s: &str) -> Result<i64, String> {
    let t = s.trim();
    let t = t.strip_prefix('#').unwrap_or(t);
    let t = t.strip_prefix("card-").unwrap_or(t);
    t.parse().map_err(|_| format!("{s:?} is not a card id (e.g. 12 or #card-12)"))
}

words! {
    /// A hand-in or an open question is separate from progress. Unfamiliar words (including legacy
    /// "review") stay readable; edits validate them after the drop path, in the same order as the other
    /// patch fields. `ALL`: the accepted stages, in board order.
    pub enum CardStatus {
        Todo = "todo",
        Doing = "doing",
        Done = "done",
    }
}

impl CardStatus {
    /// Unknown stages count as started but unfinished, as in older databases.
    pub fn parent_of<'a>(children: impl IntoIterator<Item = &'a Self>) -> Self {
        let mut started = false;
        let mut all_done = true;
        for child in children {
            started |= *child != Self::Todo;
            all_done &= *child == Self::Done;
        }
        if !started {
            Self::Todo
        } else if all_done {
            Self::Done
        } else {
            Self::Doing
        }
    }
}

#[cfg(test)]
mod tests {
    use super::CardStatus::{self, Doing, Done, Todo, Unknown};

    #[test]
    fn parent_progress_includes_unrecognized_stages() {
        assert_eq!(CardStatus::parent_of([]), Todo);
        assert_eq!(CardStatus::parent_of([&Todo, &Todo]), Todo);
        assert_eq!(CardStatus::parent_of([&Done, &Todo]), Doing);
        assert_eq!(CardStatus::parent_of([&Done, &Done]), Done);
        for word in ["review", "Done", ""] {
            assert_eq!(CardStatus::parent_of([&Done, &Unknown(word.into())]), Doing);
        }
    }
}
