//! The join code a host shows: `XXXX-XXXX-XXXX`, 12 Crockford base32 characters = 60 bits.
//!
//! - the first 30 bits: a one-time secret S (the host checks it, 5 tries)
//! - the last 30 bits: T = the first 30 bits of SHA-256(host certificate fingerprint ‖ S)
//!
//! The guest checks T against the certificate it is shown before it sends S, then pins that
//! certificate. A machine posing as the host does not know S, so it cannot pick a certificate that
//! passes; and S never leaves the guest until the check passes.

use sha2::{Digest, Sha256};

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const BITS: u32 = 30;
const MASK: u32 = (1 << BITS) - 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Code {
    pub secret: u32,
    check: u32,
}

impl Code {
    /// A new code for the host whose certificate has this fingerprint.
    pub fn new(fingerprint: &[u8; 32]) -> anyhow::Result<Self> {
        let mut b = [0u8; 4];
        getrandom::fill(&mut b).map_err(|e| anyhow::anyhow!("no randomness for the join code: {e}"))?;
        let secret = u32::from_be_bytes(b) & MASK;
        Ok(Self { secret, check: check_of(fingerprint, secret) })
    }

    /// Whether the code was made for the host with this certificate.
    pub fn matches(&self, fingerprint: &[u8; 32]) -> bool {
        check_of(fingerprint, self.secret) == self.check
    }

    /// Read as typed: case and `-`/spaces do not matter, `I`/`L` read as 1 and `O` as 0.
    pub fn parse(text: &str) -> Option<Self> {
        let mut v: u64 = 0;
        let mut n = 0;
        for c in text.chars().filter(|c| !matches!(c, '-' | ' ')) {
            let c = match c.to_ascii_uppercase() {
                'I' | 'L' => '1',
                'O' => '0',
                c => c,
            };
            let d = ALPHABET.iter().position(|&a| a as char == c)? as u64;
            v = v << 5 | d;
            n += 1;
        }
        if n != 12 {
            return None;
        }
        Some(Self { secret: u32::try_from(v >> BITS).ok()?, check: u32::try_from(v & u64::from(MASK)).ok()? })
    }
}

impl std::fmt::Display for Code {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let v = u64::from(self.secret) << BITS | u64::from(self.check);
        for i in 0..12 {
            if i > 0 && i % 4 == 0 {
                f.write_str("-")?;
            }
            let d = (v >> (55 - 5 * i)) & 31;
            write!(f, "{}", ALPHABET[d as usize] as char)?;
        }
        Ok(())
    }
}

fn check_of(fingerprint: &[u8; 32], secret: u32) -> u32 {
    let h = Sha256::new().chain_update(fingerprint).chain_update(secret.to_be_bytes()).finalize();
    u32::from_be_bytes([h[0], h[1], h[2], h[3]]) >> (32 - BITS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_check() {
        let fp = [7u8; 32];
        let c = Code::new(&fp).unwrap();
        let text = c.to_string();
        assert_eq!(text.len(), 14);
        assert_eq!(text.matches('-').count(), 2);
        assert_eq!(Code::parse(&text), Some(c));
        assert_eq!(Code::parse(&text.to_lowercase().replace('-', " ")), Some(c));
        assert!(c.matches(&fp));
        assert!(!c.matches(&[8u8; 32]));
    }

    #[test]
    fn misread_letters_and_bad_input() {
        let c = Code { secret: 0, check: 1 };
        assert_eq!(c.to_string(), "0000-0000-0001");
        assert_eq!(Code::parse("oooo-OOOO-000l"), Some(c));
        assert_eq!(Code::parse("0000-0000-001"), None);
        assert_eq!(Code::parse("0000-0000-000U"), None);
    }
}
