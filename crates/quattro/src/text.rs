//! Small tools for text.

use regex::Regex;

/// A pattern written in the code. Not for one that is read from somewhere.
#[expect(clippy::expect_used, reason = "wrong ones are found the first time they are used, by the tests")]
pub fn pattern(p: &'static str) -> Regex {
    Regex::new(p).expect("a pattern in the code")
}

/// The first `most` characters of a text that is longer.
pub fn cut(text: &str, most: usize) -> Option<&str> {
    text.char_indices().nth(most).and_then(|(end, _)| text.get(..end))
}

#[cfg(test)]
mod tests {
    use super::cut;

    #[test]
    fn a_cut_counts_characters() {
        assert_eq!(cut("看一下🙂 ok", 4), Some("看一下🙂"));
        assert_eq!(cut("看一下", 3), None);
        assert_eq!(cut("看", 0), Some(""));
    }
}
