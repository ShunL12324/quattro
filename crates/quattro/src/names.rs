//! Names for members: short people's names from many languages, none of them easily taken for
//! another, and what speaks against a name someone types.

use serde::{Deserialize, Serialize};

/// 3 to 6 letters each; no two are [`alike`] (tested).
#[rustfmt::skip]
const NAMES: &[&str] = &[
    "agnes", "akira", "aldo", "amara", "anders", "anouk", "aoife", "arlo", "basil", "benoit", "bianca", "birgit",
    "bodil", "boris", "brigid", "bruno", "carlos", "celine", "chen", "chiara", "chidi", "clara", "cleo", "conor",
    "cosmo", "cyrus", "dagny", "daphne", "dario", "dawei", "delia", "dmitri", "dov", "duncan", "dusan", "edith",
    "elio", "elke", "elsa", "emil", "enzo", "eskil", "esme", "ewan", "fabio", "fang", "farah", "farid", "felix",
    "fergus", "fiona", "flora", "freya", "frida", "fumiko", "gael", "gemma", "gideon", "goran", "gordon", "greta",
    "gustav", "gwen", "hamid", "hana", "hao", "harald", "hassan", "hector", "heidi", "helga", "henrik", "hilde",
    "hugo", "ichiro", "igor", "ilse", "imani", "ines", "ingrid", "iris", "irma", "isla", "ivo", "jamal", "jarek",
    "jasper", "jelena", "jonas", "jorge", "jovan", "judith", "juno", "kai", "katya", "keiko", "kenji", "klaus",
    "kofi", "kwame", "lamar", "lars", "linh", "lola", "lorenz", "lucia", "ludo", "lupe", "mabel", "maeve", "magnus",
    "marta", "mateo", "mei", "milo", "ming", "mingus", "mira", "nadia", "naomi", "nasrin", "neha", "nestor", "nico",
    "nikhil", "nils", "nora", "odette", "oleg", "olga", "ophel", "orla", "oscar", "osman", "otis", "otto", "padma",
    "paolo", "pascal", "pavel", "pepijn", "percy", "petra", "piet", "pilar", "priya", "quinn", "rafiq", "ramona",
    "raul", "remy", "rex", "rhea", "rohan", "ronja", "rosa", "ruben", "rui", "sanna", "saskia", "selma", "sergei",
    "sigrid", "silas", "stefan", "stella", "sven", "tamsin", "tariq", "taro", "tess", "theo", "thora", "tilda",
    "tobias", "tomas", "tove", "tuan", "ulla", "ulrik", "uma", "ursula", "valdis", "vanja", "vera", "vesna",
    "victor", "viggo", "vikram", "vito", "wanda", "wassim", "wendy", "wilma", "wim", "winnie", "wolfe", "xavi",
    "xenia", "xiaoyu", "ximena", "yago", "yan", "yannis", "yara", "yasmin", "yorick", "yosef", "yuki", "yusuf",
    "yvonne", "zaid", "zainab", "zelda", "zeno", "ziggy", "zlata", "zofia", "zubin",
];

/// Engines, models and assistants: a member called one of these reads as the model it runs on.
#[rustfmt::skip]
const MODELS: &[&str] = &[
    "agy", "alexa", "antigravity", "astra", "bard", "carbon", "chatgpt", "claude", "codex", "copilot", "cursor",
    "deepseek", "devin", "fable", "gemini", "gemma", "gpt", "grok", "haiku", "jules", "kimi", "llama", "mistral",
    "mythos", "neon", "openai", "opus", "quattro", "qwen", "siri", "sonnet",
];

/// What `GET /names` answers.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Names {
    /// Free ones, unlike everyone's on the team.
    pub suggested: Vec<String>,
    /// The member the asked name is easily taken for.
    pub alike: Option<String>,
    /// The asked name is a model's or product's.
    pub model: bool,
}

/// `team`: the names in use; `former`: those of dismissed members, not suggested again.
pub fn names(like: &str, team: Vec<String>, former: Vec<String>) -> Names {
    let free: Vec<&str> = NAMES.iter().copied().filter(|n| !team.iter().chain(&former).any(|t| alike(n, t))).collect();
    // another few each time, spread over the list
    let start = chrono::Utc::now().timestamp_millis() as usize;
    let suggested = (0..free.len().min(3)).map(|i| free[(start + i * free.len() / 3) % free.len()].into()).collect();
    Names {
        suggested,
        alike: team.into_iter().find(|t| !like.is_empty() && alike(like, t)),
        model: MODELS.contains(&like),
    }
}

/// Whether two names look alike (one letter apart) or sound alike (written the same once letters
/// for the same sound are one).
fn alike(a: &str, b: &str) -> bool {
    distance(a, b) < 2 || sound(a) == sound(b)
}

fn sound(name: &str) -> String {
    let mut s = name.to_lowercase();
    for (from, to) in [
        ("ph", "f"),
        ("ck", "k"),
        ("ch", "k"),
        ("sh", "s"),
        ("th", "t"),
        ("ij", "i"),
        ("x", "ks"),
        ("c", "k"),
        ("q", "k"),
        ("y", "i"),
        ("z", "s"),
        ("w", "v"),
        ("j", "i"),
        ("ei", "i"),
        ("ie", "i"),
        ("h", ""),
    ] {
        s = s.replace(from, to);
    }
    let mut out = String::new();
    for c in s.chars() {
        if !out.ends_with(c) {
            out.push(c);
        }
    }
    out.trim_end_matches('e').to_string()
}

/// Letters to change, add or leave out to get from one to the other.
fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.chars().enumerate() {
        let mut next = vec![i + 1];
        for (j, y) in b.iter().enumerate() {
            next.push((row[j + 1] + 1).min(next[j] + 1).min(row[j] + usize::from(x != *y)));
        }
        row = next;
    }
    row[b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_has_no_look_alikes_models_or_reserved_names() {
        assert!(NAMES.len() >= 200, "{}", NAMES.len());
        for (i, a) in NAMES.iter().enumerate() {
            assert!((3..=6).contains(&a.len()) && crate::model::valid_name(a), "{a}");
            assert!(!MODELS.contains(a) && *a != "lead", "{a}");
            for b in &NAMES[i + 1..] {
                assert!(!alike(a, b), "{a} and {b}");
            }
        }
        for (a, b) in [("kai", "kay"), ("sofia", "sophia"), ("mira", "mina"), ("zoe", "zoey"), ("erik", "eric")] {
            assert!(alike(a, b), "{a} and {b}");
        }
        assert!(!alike("kai", "mira"));
    }

    #[test]
    fn suggestions_are_free_and_unlike_the_team() {
        let team = || vec!["kay".to_string(), "lead".to_string()];
        let n = names("kai", team(), vec!["mira".into()]);
        assert_eq!((n.alike.as_deref(), n.model, n.suggested.len()), (Some("kay"), false, 3));
        assert!(n.suggested.iter().all(|s| s != "kai" && s != "mira"));
        assert!(names("opus", team(), vec![]).model);
        assert_eq!(names("", team(), vec![]).alike, None);
        assert!(names("", NAMES.iter().map(|s| s.to_string()).collect(), vec![]).suggested.is_empty());
    }
}
