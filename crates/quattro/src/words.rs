//! Fixed lists of words that are kept in the database and sent to the app and to paired computers.

/// An enum with one word for each of its values. A word that is in none of them (an older database, a
/// paired computer with another version) is kept as `Unknown` and goes out again unchanged.
macro_rules! words {
    ($(#[$about:meta])* pub enum $name:ident { $($(#[$doc:meta])* $value:ident = $word:literal,)+ }) => {
        $(#[$about])*
        #[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
        #[serde(from = "String")]
        pub enum $name {
            $($(#[$doc])* $value,)+
            /// A word this version does not know.
            Unknown(String),
        }

        impl $name {
            /// The known ones, in this order.
            pub const ALL: [Self; [$($word),+].len()] = [$(Self::$value),+];

            pub fn as_str(&self) -> &str {
                match self {
                    $(Self::$value => $word,)+
                    Self::Unknown(word) => word,
                }
            }
        }

        impl From<String> for $name {
            fn from(word: String) -> Self {
                Self::ALL.into_iter().find(|s| s.as_str() == word).unwrap_or(Self::Unknown(word))
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.pad(self.as_str())
            }
        }
    };
}
pub(crate) use words;

#[cfg(test)]
mod tests {
    use crate::model::{MessageKind, ThreadState};
    use crate::tasks::CardStatus;

    /// The words stand in databases and on paired computers: they never change, and one that is not
    /// known here is read and goes out as it came.
    #[test]
    fn words_are_read_and_written_as_they_are() {
        fn same<T: From<String> + serde::Serialize + serde::de::DeserializeOwned>(words: &[&str]) {
            for word in words {
                let read: T = serde_json::from_value(serde_json::json!(word)).unwrap();
                assert_eq!(serde_json::json!(read), *word);
                assert_eq!(serde_json::json!(T::from(word.to_string())), *word);
            }
        }
        fn known<T: serde::Serialize>(all: &[T]) -> serde_json::Value {
            serde_json::json!(all)
        }
        let states = ["done", "asks", "working", "waits", "stopped", "idle"];
        let kinds = ["chat", "ask", "system", "note", "aside"];
        assert_eq!(known(&ThreadState::ALL), serde_json::json!(states));
        assert_eq!(known(&MessageKind::ALL), serde_json::json!(kinds));
        assert_eq!(known(&CardStatus::ALL), serde_json::json!(["todo", "doing", "done"]));
        same::<ThreadState>(&[&states[..], &["paused", ""]].concat());
        same::<MessageKind>(&[&kinds[..], &["poll", "Chat"]].concat());
        same::<CardStatus>(&["review", "Done", ""]);
        assert_eq!(ThreadState::from("paused".to_string()), ThreadState::Unknown("paused".into()));
    }
}
