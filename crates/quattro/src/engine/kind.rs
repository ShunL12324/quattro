//! Supported engines and their stable names in commands, storage and the API.

use clap::ValueEnum;

#[derive(Clone, Copy, Debug, Eq, PartialEq, ValueEnum)]
pub(crate) enum Engine {
    Claude,
    Codex,
    Agy,
}

impl Engine {
    pub fn all() -> impl Iterator<Item = Self> {
        Self::value_variants().iter().copied()
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::all().find(|engine| engine.name() == name)
    }

    pub fn names() -> impl Iterator<Item = &'static str> {
        Self::all().map(Self::name)
    }

    pub fn choices() -> String {
        Self::names().collect::<Vec<_>>().join(", ")
    }
}

#[cfg(test)]
mod tests {
    use super::Engine;

    #[test]
    fn stored_names_round_trip_in_display_order() {
        assert_eq!(Engine::choices(), "claude, codex, agy");
        for engine in Engine::all() {
            assert_eq!(Engine::parse(engine.name()), Some(engine));
        }
        assert_eq!(Engine::parse("AGY"), None);
        assert_eq!(Engine::parse(""), None);
    }
}
