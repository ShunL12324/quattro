//! Task state shared by storage, scheduling, the API and the command line.

pub mod checkpoints;

use std::fmt;

use serde::{Deserialize, Serialize, Serializer};

/// A card id as written anywhere: `12`, `#12`, `card-12`, `#card-12`.
pub(crate) fn card_id(s: &str) -> Result<i64, String> {
    let t = s.trim();
    let t = t.strip_prefix('#').unwrap_or(t);
    let t = t.strip_prefix("card-").unwrap_or(t);
    t.parse().map_err(|_| format!("{s:?} is not a card id (e.g. 12 or #card-12)"))
}

/// A hand-in or an open question is separate from progress.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(from = "String")]
pub enum CardStatus {
    Todo,
    Doing,
    Done,
    /// Keep unfamiliar words (including legacy "review") readable. Edits validate
    /// them after the drop path, in the same order as the other patch fields.
    Unknown(String),
}

impl CardStatus {
    /// Accepted stages, in board order.
    pub const ALL: [Self; 3] = [Self::Todo, Self::Doing, Self::Done];

    pub fn as_str(&self) -> &str {
        match self {
            Self::Todo => "todo",
            Self::Doing => "doing",
            Self::Done => "done",
            Self::Unknown(word) => word,
        }
    }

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

impl From<String> for CardStatus {
    fn from(word: String) -> Self {
        Self::ALL.into_iter().find(|s| s.as_str() == word).unwrap_or(Self::Unknown(word))
    }
}

impl Serialize for CardStatus {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl fmt::Display for CardStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.pad(self.as_str())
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
