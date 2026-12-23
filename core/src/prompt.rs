//! What Quattro tells a member, all in English; what people wrote goes in as it is.

use std::fmt::Write;

use sha2::{Digest, Sha256};

use crate::contract::{Comment, Id, Member, Post, Project, Work, WorkState};
use crate::model::first_line;
use crate::store::{Wake, Why};

/// A moderator's rules, given when its conversation starts and again when they changed.
pub fn moderator_rules(me: &Member, project: &Project) -> String {
    include_str!("moderator.md")
        .replace("\r\n", "\n")
        .replace("{name}", &me.name)
        .replace("{project}", &project.name)
        .replace("{path}", &project.path)
        .replace("{sections}", &project.sections.join(", "))
}

/// The rules of any other member of a post.
pub fn member_rules(me: &Member, moderator: &str, project: &Project) -> String {
    include_str!("member.md")
        .replace("\r\n", "\n")
        .replace("{name}", &me.name)
        .replace("{role}", me.role.as_deref().unwrap_or("a member"))
        .replace("{moderator}", moderator)
        .replace("{project}", &project.name)
        .replace("{path}", &project.path)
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
    /// With the piece each is about.
    pub comments: Vec<(Comment, Option<i64>)>,
    pub works: Vec<Work>,
    /// Who can be named in it.
    pub members: Vec<Member>,
    /// Who reads it.
    pub me: i64,
    /// The piece the run is about; `None`: the post itself.
    pub work: Option<i64>,
    /// The newest comment on that which the conversation knows; `None`: it knows nothing of it.
    pub seen: Option<i64>,
    /// Why the last run about the piece failed, if it did.
    pub broke: Option<String>,
}

impl Thread {
    fn name(&self, id: Id) -> &str {
        self.members.iter().find(|m| m.id == id).map_or("a former member", |m| &m.name)
    }

    fn who(&self, author: Option<Id>) -> &str {
        author.map_or("boss", |id| self.name(id))
    }

    fn moderates(&self) -> bool {
        self.post.moderator.0 == self.me
    }

    fn piece(&self) -> Option<&Work> {
        self.works.iter().find(|w| Some(w.id.0) == self.work)
    }

    /// The newest comment on what the run is about.
    pub fn newest(&self) -> i64 {
        self.comments.iter().filter(|(_, w)| *w == self.work).map(|(c, _)| c.id.0).max().unwrap_or(0)
    }

    fn head(&self) -> String {
        let p = &self.post;
        let mut out = format!("# Post #{}: {}\n\nFrom {}:\n\n{}\n", p.n, p.title, self.who(p.author), p.body);
        if let Some(result) = &p.result {
            let _ = write!(out, "\nSolved: {result}\n");
        }
        out
    }

    /// The post, its pieces and all its comments.
    pub fn whole(&self) -> String {
        let mut out = self.head();
        self.said(&mut out, None);
        for w in &self.works {
            self.branch(&mut out, w);
        }
        out
    }

    /// The comments about one thing; a piece's own comment is not among them.
    fn said(&self, out: &mut String, work: Option<i64>) {
        for (c, _) in self.comments.iter().filter(|(c, w)| *w == work && Some(c.id.0) != work) {
            self.comment(out, c, false);
        }
    }

    /// A piece with everything said about it.
    fn branch(&self, out: &mut String, w: &Work) {
        let _ = write!(out, "\n# Piece {}: {}\n\n{}", w.id.0, w.title, self.stands(w));
        if !w.helpers.is_empty() {
            let names: Vec<&str> = w.helpers.iter().map(|h| self.name(*h)).collect();
            let _ = write!(out, " Looking on: {}.", names.join(", "));
        }
        if let Some((c, _)) = self.comments.iter().find(|(c, _)| c.id == w.id) {
            let _ = write!(out, "\n\n{}\n", c.body);
        }
        self.said(out, Some(w.id.0));
    }

    /// How a piece stands, in a sentence or two.
    fn stands(&self, w: &Work) -> String {
        let owner = self.name(w.owner);
        let mut out = match w.state {
            WorkState::Waiting => {
                let first: Vec<String> = w
                    .after
                    .iter()
                    .filter(|a| self.works.iter().any(|w| w.id == **a && w.state != WorkState::Done))
                    .map(|a| a.0.to_string())
                    .collect();
                format!("Owner: {owner}. Waits for piece {}.", first.join(", "))
            }
            WorkState::Doing => format!("Owner: {owner}. Not done yet."),
            WorkState::Asking => format!("Owner: {owner}. Waits for an answer of the boss's."),
            WorkState::Review => format!("Owner: {owner}. To be merged: {}", w.result.as_deref().unwrap_or_default()),
            WorkState::Done => format!("Owner: {owner}. Done: {}", w.result.as_deref().unwrap_or_default()),
        };
        if let Some(b) = w.branch.as_ref().filter(|b| b.folder.is_some() && w.state != WorkState::Done) {
            let folder = b.folder.as_deref().unwrap_or_default();
            let _ = write!(out, " Branch {} (from {}), in the folder `{folder}`.", b.name, b.into);
        }
        out
    }

    /// One line for each piece but the one the run is about.
    fn others(&self, out: &mut String) {
        let others: Vec<&Work> = self.works.iter().filter(|w| Some(w.id.0) != self.work).collect();
        if !others.is_empty() {
            out.push_str("\n# Other pieces of this post\n\n");
        }
        for w in others {
            let _ = writeln!(out, "- Piece {}: {}. {}", w.id.0, w.title, self.stands(w));
        }
    }

    fn comment(&self, out: &mut String, c: &Comment, quote: bool) {
        let _ = write!(out, "\n## Comment {} from {}", c.id.0, self.who(c.author));
        if let Some((to, _)) = c.parent.and_then(|id| self.comments.iter().find(|(c, _)| c.id == id)) {
            if self.works.iter().any(|w| w.id == to.id) {
                let _ = write!(out, ", to piece {}", to.id.0);
            } else {
                let _ = write!(out, ", to comment {} from {}", to.id.0, self.who(to.author));
                if quote {
                    let _ = write!(out, " (\"{}\")", first_line(&to.body, 80));
                }
            }
        }
        let _ = write!(out, "\n\n{}\n", c.body);
    }

    /// What is new, for a conversation that knows the rest.
    pub fn news(&self, wakes: &[Wake]) -> String {
        let mut out = again(wakes).to_string();
        // the post itself again, or a piece it hears of for the first time
        let Some(seen) = self.seen.filter(|_| wakes.iter().all(|w| w.comment.is_some())) else {
            match self.piece() {
                Some(w) => {
                    let _ = writeln!(out, "In post #{}, a piece you have not seen yet:", self.post.n);
                    self.branch(&mut out, w);
                    self.others(&mut out);
                }
                None => {
                    out.push_str(&self.head());
                    self.said(&mut out, None);
                    self.others(&mut out);
                }
            }
            self.to_do(&mut out, wakes);
            return out;
        };
        let new: Vec<&Comment> = (self.comments.iter())
            .filter(|(c, w)| {
                let woke = wakes.iter().any(|w| w.why == Why::Said && w.comment == Some(c.id.0));
                woke || (*w == self.work && c.id.0 > seen && c.author != Some(Id(self.me)))
            })
            .map(|(c, _)| c)
            .collect();
        if !new.is_empty() {
            let _ = match self.piece() {
                Some(w) => writeln!(out, "New in post #{}, piece {} ({}):", self.post.n, w.id.0, w.title),
                None => writeln!(out, "New in post #{}:", self.post.n),
            };
        }
        for c in new {
            self.comment(&mut out, c, true);
        }
        self.events(&mut out, wakes);
        if self.moderates() && self.work.is_some() {
            self.others(&mut out);
        }
        out
    }

    /// Everything it needs, for a conversation that starts, and what it is to look at.
    pub fn all(&self, wakes: &[Wake]) -> String {
        let mut out = format!("{}{}", again(wakes), self.head());
        if self.moderates() {
            let standing = self.members.iter().filter(|m| m.id.0 != self.me);
            let lines: Vec<String> =
                standing.map(|m| format!("- {}: {}\n", m.name, m.role.as_deref().unwrap_or("a member"))).collect();
            if !lines.is_empty() {
                let _ = write!(out, "\n# Members you can give work to\n\n{}", lines.concat());
            }
        }
        if self.moderates() || self.work.is_none() {
            self.said(&mut out, None);
        }
        self.others(&mut out);
        if let Some(w) = self.piece() {
            self.branch(&mut out, w);
        }
        self.to_do(&mut out, wakes);
        out
    }

    fn to_do(&self, out: &mut String, wakes: &[Wake]) {
        let said = wakes.iter().filter(|w| w.why == Why::Said);
        let new: Vec<String> = said.filter_map(|w| w.comment).map(|id| id.to_string()).collect();
        if !new.is_empty() {
            let _ = write!(out, "\nNot dealt with yet: comment {}.\n", new.join(", "));
        }
        self.events(out, wakes);
    }

    /// What happened to the piece.
    fn events(&self, out: &mut String, wakes: &[Wake]) {
        let Some(w) = self.piece() else { return };
        let (id, owner, has) = (w.id.0, self.name(w.owner), |why: Why| wakes.iter().any(|w| w.why == why));
        if has(Why::Starts) {
            let _ = write!(out, "\nPiece {id} is yours, and you can start.\n");
        }
        if has(Why::Done) {
            let what = match w.state {
                WorkState::Review => "Look at it, then merge it or say what is missing.",
                WorkState::Done => "It changed no files on a branch, so there is nothing to merge.",
                _ => "It is not done any more: its owner is at it again.",
            };
            let _ = write!(out, "\n{owner} said that piece {id} ({}) is done. {}\n{what}\n", w.title, self.stands(w));
        }
        if has(Why::Stuck) && w.state == WorkState::Doing {
            let _ = write!(out, "\nPiece {id} ({}) is not done, and nobody is on it. {}\n", w.title, self.stands(w));
            if let Some(why) = &self.broke {
                let _ = writeln!(out, "The last turn about it failed: {why}");
            }
            out.push_str("See what is missing, and name the owner to go on, or drop the piece.\n");
        }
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

    fn member(id: i64, name: &str, role: Option<&str>) -> Member {
        Member {
            id: Id(id),
            rev: Rev(1),
            project: Id(1),
            name: name.into(),
            form: "coil".into(),
            engine: Engine::Claude,
            model: None,
            role: role.map(Into::into),
            left: false,
            post: Some(Id(1)),
        }
    }

    fn comment(
        id: i64,
        parent: Option<i64>,
        author: Option<i64>,
        body: &str,
        work: Option<i64>,
    ) -> (Comment, Option<i64>) {
        let comment = Comment {
            id: Id(id),
            rev: Rev(1),
            key: String::new(),
            post: Id(1),
            parent: parent.map(Id),
            author: author.map(Id),
            body: body.into(),
            created_at: Ms(0),
        };
        (comment, work)
    }

    fn thread() -> Thread {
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
            comments: vec![comment(3, None, Some(7), "8000", None), comment(4, Some(3), None, "And a title?", None)],
            works: vec![],
            members: vec![member(7, "vic", None), member(8, "kai", Some("backend")), member(9, "rex", Some("tests"))],
            me: 7,
            work: None,
            seen: Some(3),
            broke: None,
        }
    }

    fn wake(comment: Option<i64>, tries: i64) -> Wake {
        Wake { id: 1, comment, tries, why: Why::Said }
    }

    /// Two pieces: 5 of kai's, under way, and 6 of rex's, that waits for it.
    fn split(me: i64, work: Option<i64>, seen: Option<i64>) -> Thread {
        let piece = |id: i64, title: &str, owner: i64, after: &[i64], state: WorkState| Work {
            id: Id(id),
            rev: Rev(1),
            post: Id(1),
            title: title.into(),
            owner: Id(owner),
            helpers: vec![],
            after: after.iter().map(|a| Id(*a)).collect(),
            state,
            result: None,
            last: None,
            branch: None,
        };
        let mut t = thread();
        t.comments.extend([
            comment(5, None, Some(7), "Store it.", Some(5)),
            comment(6, None, Some(7), "Test it.", Some(6)),
            comment(8, Some(5), None, "In bytes?", Some(5)),
            comment(9, Some(8), Some(8), "In characters.", Some(5)),
        ]);
        t.works = vec![piece(5, "Store", 8, &[], WorkState::Doing), piece(6, "Tests", 9, &[5], WorkState::Waiting)];
        (t.me, t.work, t.seen) = (me, work, seen);
        t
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

    #[test]
    fn an_owner_hears_of_its_piece_and_a_line_on_the_others() {
        let starts = Wake { why: Why::Starts, ..wake(Some(5), 0) };
        let all = split(8, Some(5), None).all(&[starts]);
        for part in ["How long can it be?", "# Piece 5: Store", "Store it.", "## Comment 8 from boss, to piece 5"] {
            assert!(all.contains(part), "{part}: {all}");
        }
        assert!(all.contains("- Piece 6: Tests. Owner: rex. Waits for piece 5.\n"), "{all}");
        assert!(all.ends_with("Piece 5 is yours, and you can start.\n"), "{all}");
        assert!(!all.contains("Test it.") && !all.contains("And a title?") && !all.contains("Members you"), "{all}");
        // one that goes on hears what it does not know yet, also what did not wake it, but not itself
        let news = split(8, Some(5), Some(5)).news(&[wake(Some(8), 0)]);
        assert_eq!(news, "New in post #12, piece 5 (Store):\n\n## Comment 8 from boss, to piece 5\n\nIn bytes?\n");
        // a second piece of its own is told whole
        let news = split(9, Some(6), None).news(&[Wake { why: Why::Starts, ..wake(Some(6), 0) }]);
        assert!(news.contains("Test it.") && !news.contains("How long can it be?"), "{news}");
    }

    #[test]
    fn the_moderator_hears_how_a_piece_goes() {
        let told = |state: WorkState, why: Why, broke: Option<&str>| {
            let mut t = split(7, Some(5), Some(9));
            t.works[0].state = state;
            t.works[0].result = Some("Stored".into());
            t.broke = broke.map(Into::into);
            t.news(&[Wake { why, ..wake(Some(5), 0) }])
        };
        let done = told(WorkState::Review, Why::Done, None);
        assert!(done.contains("kai said that piece 5 (Store) is done.") && done.contains("then merge it"), "{done}");
        assert!(done.contains("- Piece 6: Tests."), "{done}");
        assert!(told(WorkState::Done, Why::Done, None).contains("nothing to merge"));
        let stuck = told(WorkState::Doing, Why::Stuck, Some("out of quota"));
        assert!(stuck.contains("nobody is on it") && stuck.contains("failed: out of quota"), "{stuck}");
        // (someone took it up since)
        assert!(!told(WorkState::Review, Why::Stuck, None).contains("nobody is on it"));
        // a new conversation of the moderator's gets who is there
        assert!(split(7, None, None).all(&[wake(None, 0)]).contains("- kai: backend\n- rex: tests\n"));
    }

    /// What Quattro itself says is English, whatever the people write.
    #[test]
    fn quattros_own_words_are_ascii() {
        let member = member(7, "vic", Some("backend"));
        let project = Project { id: Id(1), rev: Rev(1), name: "demo".into(), path: "/demo".into(), sections: vec![] };
        let rules = moderator_rules(&member, &project);
        assert!(rules.is_ascii() && new_rules(&rules).is_ascii());
        assert!(rules.contains("**vic**") && !rules.contains(['{', '}']));
        assert_ne!(version(&rules), version(&new_rules(&rules)));
        let rules = member_rules(&member, "nova", &project);
        assert!(rules.is_ascii() && !rules.contains(['{', '}']), "{rules}");
        assert!(rules.contains("**vic**: backend") && rules.contains("@nova"));
    }
}
