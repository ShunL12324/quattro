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

/// Two lowercase digits per byte, including leading zeroes in tokens and fingerprints.
pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        text.push(char::from(DIGITS[usize::from(byte >> 4)]));
        text.push(char::from(DIGITS[usize::from(byte & 15)]));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::{cut, hex};

    #[test]
    fn hex_preserves_byte_width() {
        assert_eq!(hex(&[]), "");
        assert_eq!(hex(&[0, 1, 15, 16, 171, 255]), "00010f10abff");
    }

    #[test]
    fn a_cut_counts_characters() {
        assert_eq!(cut("看一下🙂 ok", 4), Some("看一下🙂"));
        assert_eq!(cut("看一下", 3), None);
        assert_eq!(cut("看", 0), Some(""));
    }
}
