//! What a project sets for itself: `<project>/.quattro/settings.json`, next to its attachments. Read
//! when it is needed; without the file, or with a mistake in it, the defaults hold.
//!
//! ```json
//! { "memory": 200000, "checks": ["pnpm layout"] }
//! ```

use std::path::Path;

use serde::Deserialize;

/// Tokens in a member's context at which its engine puts a summary in their place. (By themselves
/// Claude Code and Codex wait until about 370,000 and 245,000, Antigravity until 512,000.)
const MEMORY: u64 = 150_000;
/// Less than this fills up again right after a summary (the rules, tools and the summary stay).
const LEAST: u64 = 100_000;

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct Project {
    /// See [`MEMORY`]; 0 leaves it to the engine.
    memory: Option<u64>,
    /// Commands that are checks besides those known (crate::checks::passed): `pnpm layout`.
    pub checks: Vec<String>,
}

impl Project {
    pub fn of(dir: &Path) -> Self {
        let file = dir.join(".quattro").join("settings.json");
        let Ok(text) = std::fs::read_to_string(&file) else { return Self::default() };
        serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap_or_else(|e| {
            eprintln!("quattro: {}: {e}", file.display());
            Self::default()
        })
    }

    /// At how many tokens a member's memory becomes a summary; `None`: when the engine does it itself.
    pub fn memory(&self) -> Option<u64> {
        match self.memory {
            Some(0) => None,
            Some(n) => Some(n.max(LEAST)),
            None => Some(MEMORY),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_sets_its_own() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(Project::of(dir.path()).memory(), Some(MEMORY));
        std::fs::create_dir(dir.path().join(".quattro")).unwrap();
        let set = |text: &str| {
            std::fs::write(dir.path().join(".quattro/settings.json"), text).unwrap();
            Project::of(dir.path())
        };
        assert_eq!(set(r#"{ "memory": 200000 }"#).memory(), Some(200_000));
        assert_eq!(set(r#"{ "memory": 0 }"#).memory(), None);
        assert_eq!(set(r#"{ "memory": 5000 }"#).memory(), Some(LEAST));
        let p = set(r#"{ "checks": ["pnpm layout"], "later": 1 }"#);
        assert_eq!((p.memory(), p.checks.len()), (Some(MEMORY), 1));
        assert_eq!(set("{ broken").memory(), Some(MEMORY));
    }
}
