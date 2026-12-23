//! What Quattro tells a member, all in English; what people wrote goes in as it is.

use std::collections::HashMap;
use std::fmt::Write;

use sha2::{Digest, Sha256};

use crate::contract::{Comment, Id, Member, Post, Project};
use crate::model::first_line;
use crate::store::Wake;

/// A moderator's rules, given when its conversation starts and again when they changed.
pub fn moderator_rules(me: &Member, project: &Project) -> String {
    include_str!("moderator.md")
        .replace("\r\n", "\n")
        .replace("{name}", &me.name)
        .replace("{project}", &project.name)
        .replace("{path}", &project.path)
        .replace("{sections}", &project.sections.join(", "))
}

/// Tells rules apart.
pub fn version(rules: &str) -> String {
    Sha256::digest(rules.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// Put before a message when the rules changed since the conversation started.
pub fn new_rules(rules: &str) -> String {
    format!("Quattro's rules have changed. These replace the ones you were given:\n\n{rules}\n---\n\n")
}

/// A post as its members read it.
pub struct Thread {
    pub post: Post,
    pub comments: Vec<Comment>,
    /// Names by member.
    pub names: HashMap<i64, String>,
}

impl Thread {
    fn who(&self, author: Option<Id>) -> &str {
        author.map_or("boss", |id| self.names.get(&id.0).map_or("a former member", |n| n))
    }

    /// The post and all its comments.
    pub fn whole(&self) -> String {
        let p = &self.post;
        let mut out = format!("# Post #{}: {}\n\nFrom {}:\n\n{}\n", p.n, p.title, self.who(p.author), p.body);
        if let Some(result) = &p.result {
            let _ = write!(out, "\nSolved: {result}\n");
        }
        for c in &self.comments {
            self.comment(&mut out, c, false);
        }
        out
    }

    fn comment(&self, out: &mut String, c: &Comment, quote: bool) {
        let _ = write!(out, "\n## Comment {} from {}", c.id.0, self.who(c.author));
        if let Some(to) = c.parent.and_then(|id| self.comments.iter().find(|c| c.id == id)) {
            let _ = write!(out, ", to comment {} from {}", to.id.0, self.who(to.author));
            if quote {
                let _ = write!(out, " (\"{}\")", first_line(&to.body, 80));
            }
        }
        let _ = write!(out, "\n\n{}\n", c.body);
    }

    /// What is new, for a conversation that knows the rest.
    pub fn news(&self, wakes: &[Wake]) -> String {
        let mut out = again(wakes).to_string();
        if wakes.iter().any(|w| w.comment.is_none()) {
            out.push_str(&self.whole());
            return out;
        }
        let _ = writeln!(out, "New in post #{}:", self.post.n);
        for c in self.comments.iter().filter(|c| wakes.iter().any(|w| w.comment == Some(c.id.0))) {
            self.comment(&mut out, c, true);
        }
        out
    }

    /// Everything, for a conversation that starts, and what it is to look at.
    pub fn all(&self, wakes: &[Wake]) -> String {
        let mut out = format!("{}{}", again(wakes), self.whole());
        let new: Vec<String> = wakes.iter().filter_map(|w| w.comment).map(|id| id.to_string()).collect();
        if !new.is_empty() {
            let _ = write!(out, "\nNot dealt with yet: comment {}.\n", new.join(", "));
        }
        out
    }
}

/// Before a run that follows a failed one.
fn again(wakes: &[Wake]) -> &'static str {
    if wakes.iter().any(|w| w.tries > 0) {
        "Your last turn broke off. First check what you had done already (`quattro read` shows what you said), and do \
         not do it twice.\n\n"
    } else {
        ""
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{Engine, Ms, PostState, Rev};

    fn thread() -> Thread {
        let comment = |id: i64, parent: Option<i64>, author: Option<i64>, body: &str| Comment {
            id: Id(id),
            rev: Rev(1),
            key: String::new(),
            post: Id(1),
            parent: parent.map(Id),
            author: author.map(Id),
            body: body.into(),
            created_at: Ms(0),
        };
        Thread {
            post: Post {
                id: Id(1),
                rev: Rev(1),
                key: String::new(),
                project: Id(1),
                n: 12,
                title: "Limits".into(),
                section: None,
                body: "How long can it be?".into(),
                author: None,
                moderator: Id(7),
                origin: None,
                joined: None,
                news: false,
                seen_at: None,
                state: PostState::Doing,
                result: None,
                last: None,
                working: vec![],
                work: vec![],
                created_at: Ms(0),
                active_at: Ms(0),
            },
            comments: vec![comment(3, None, Some(7), "8000"), comment(4, Some(3), None, "And a title?")],
            names: [(7, "vic".to_string())].into(),
        }
    }

    fn wake(comment: Option<i64>, tries: i64) -> Wake {
        Wake { id: 1, comment, tries }
    }

    #[test]
    fn a_conversation_hears_only_what_is_new() {
        let news = thread().news(&[wake(Some(4), 0)]);
        assert_eq!(
            news,
            "New in post #12:\n\n## Comment 4 from boss, to comment 3 from vic (\"8000\")\n\nAnd a title?\n"
        );
        assert!(thread().news(&[wake(Some(4), 1)]).starts_with("Your last turn broke off."));
    }

    #[test]
    fn a_new_conversation_hears_everything() {
        let all = thread().all(&[wake(Some(4), 0)]);
        for part in ["# Post #12: Limits", "How long can it be?", "## Comment 3 from vic\n\n8000", "yet: comment 4."] {
            assert!(all.contains(part), "{part}: {all}");
        }
    }

    /// What Quattro itself says is English, whatever the people write.
    #[test]
    fn quattros_own_words_are_ascii() {
        let member = Member {
            id: Id(7),
            rev: Rev(1),
            project: Id(1),
            name: "vic".into(),
            form: "coil".into(),
            engine: Engine::Claude,
            model: None,
            role: None,
            left: false,
            post: Some(Id(1)),
        };
        let project = Project { id: Id(1), rev: Rev(1), name: "demo".into(), path: "/demo".into(), sections: vec![] };
        let rules = moderator_rules(&member, &project);
        assert!(rules.is_ascii() && new_rules(&rules).is_ascii());
        assert!(rules.contains("**vic**") && !rules.contains(['{', '}']));
        assert_ne!(version(&rules), version(&new_rules(&rules)));
    }
}
