//! What Quattro tells a member, all in English; what people wrote goes in as it is.

use std::fmt::Write;

use sha2::{Digest, Sha256};

use crate::contract::{Comment, Id, Member, Post, PostState, Project, Question, QuestionState, Work, WorkState};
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
    pub questions: Vec<Question>,
    /// Who can be named in it, and whoever wrote in it.
    pub members: Vec<Member>,
    /// Who reads it.
    pub me: i64,
    /// The piece the run is about; `None`: the post itself.
    pub work: Option<i64>,
    /// The newest comment on that which the conversation knows; `None`: it knows nothing of it.
    pub seen: Option<i64>,
    /// Why the last run about the piece failed, if it did.
    pub broke: Option<String>,
    /// Who failed in the post, and why.
    pub failed: Vec<(i64, String)>,
    /// What the boss said to someone who failed with it: the comment, to whom, and why.
    pub lost: Vec<(i64, i64, String)>,
    /// Pieces the boss stopped.
    pub held: Vec<i64>,
    /// Where its pieces come together: branch, the branch that goes into, folder.
    pub whole: Option<(String, String, String)>,
    /// Where it was split off.
    pub origin: Option<Beginning>,
    /// The number of the post it was joined to.
    pub joined: Option<i64>,
    /// The number of a later post that changed what this one came to.
    pub newer: Option<i64>,
    /// Posts joined to it that have a branch: number, branch, and where that was to go.
    pub joined_here: Vec<(i64, String, String)>,
    /// For a moderator whose run starts: what was split off from its post.
    pub split_off: Vec<Post>,
    /// For a moderator that is new: the project's other posts.
    pub other_posts: Vec<Post>,
}

/// Where a post was split off, as its moderator is told.
pub struct Beginning {
    pub post: Post,
    /// The comments from the top down to the one; empty: it was the post's own text.
    pub branch: Vec<Comment>,
    pub members: Vec<Member>,
}

fn name_in(members: &[Member], author: Option<Id>) -> &str {
    let named = |id| members.iter().find(|m| m.id == id).map_or("a former member", |m| &m.name);
    author.map_or("boss", named)
}

/// Another post, in one line.
fn line_on(p: &Post) -> String {
    let how = match (p.state, &p.result) {
        (PostState::Done, Some(result)) => format!("Solved: {}", first_line(result, 120)),
        (PostState::Done, None) => "Joined to another post".into(),
        (PostState::Asking, _) => "Open, asks the boss".into(),
        (PostState::Halted, _) => "Open, nobody is on it".into(),
        (PostState::Doing, _) => "Open".into(),
    };
    format!("- #{} {}. {how}\n", p.n, first_line(&p.title, 80))
}

impl Thread {
    fn name(&self, id: Id) -> &str {
        name_in(&self.members, Some(id))
    }

    fn who(&self, author: Option<Id>) -> &str {
        name_in(&self.members, author)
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
        if let Some(from) = &self.origin {
            let comment = p.origin.as_ref().and_then(|o| o.comment);
            let at = comment.map_or(String::new(), |c| format!(", comment {}", c.0));
            let _ = write!(out, "\nSplit off from post #{}{at}.\n", from.post.n);
        }
        if let Some(result) = &p.result {
            let _ = write!(out, "\nSolved: {result}\n");
        }
        if let Some(n) = self.newer {
            let _ = write!(out, "\nPost #{n} has changed that since: what it came to counts.\n");
        }
        if let Some(n) = self.joined {
            let _ = write!(out, "\nJoined to post #{n}, which goes on with it.\n");
        }
        out
    }

    /// What it was split off from: that post, and how it came to the comment.
    fn beginning(&self, out: &mut String) {
        let Some(from) = &self.origin else { return };
        let p = &from.post;
        let _ = write!(out, "\n# Where it came from: post #{}: {}\n\n", p.n, p.title);
        let _ = write!(out, "{}From {}:\n\n{}\n", line_on(p), name_in(&from.members, p.author), p.body);
        for c in &from.branch {
            let _ = write!(out, "\n## Comment {} there, from {}\n\n", c.id.0, name_in(&from.members, c.author));
            // (split off as it is, the post is that comment)
            let same = c.body.trim() == self.post.body.trim();
            let _ = writeln!(out, "{}", if same { "(This post's text.)" } else { &c.body });
        }
        let _ = write!(out, "\nIts own moderator goes on with the rest of it. More: `quattro read '#{}'`.\n", p.n);
    }

    /// What else there is in the project, and what became of what was split off here.
    fn elsewhere(&self, out: &mut String) {
        for (title, posts) in [
            ("Split off from this post; others are on it", &self.split_off),
            ("Other posts of the project", &self.other_posts),
        ] {
            if !posts.is_empty() {
                let _ = write!(out, "\n# {title}\n\n{}", posts.iter().map(line_on).collect::<String>());
            }
        }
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
            WorkState::Doing if self.held.contains(&w.id.0) => format!("Owner: {owner}. The boss stopped it."),
            WorkState::Doing => format!("Owner: {owner}. Not done yet."),
            WorkState::Asking => format!("Owner: {owner}. A question about it waits for the boss."),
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
        if let Some((branch, into, folder)) = self.whole.as_ref().filter(|_| self.moderates()) {
            let _ = write!(
                out,
                "\nWhat this post changes is together on {branch}, in the folder `{folder}`. `quattro solve` brings it into \
                 {into}.\n"
            );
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
        let from = c.body.strip_prefix('#').and_then(|b| b.split_once("\n\n")?.0.parse::<i64>().ok());
        if let Some((n, branch, into)) = self.joined_here.iter().find(|j| Some(j.0) == from) {
            let _ = write!(
                out,
                "\n(#{n} was joined to this post. What was made for it already is on the branch {branch}; what of \
                 that is not in {into} yet is this post's to bring in.)\n"
            );
        }
        self.asked(out, c);
    }

    /// Of a question: its options and how it stands; of an answer: the option it takes.
    fn asked(&self, out: &mut String, c: &Comment) {
        if let Some(q) = self.questions.iter().find(|q| q.id == c.id) {
            let state = match q.state {
                QuestionState::Open => "open",
                QuestionState::Answered => "answered",
                QuestionState::Withdrawn => "withdrawn",
            };
            let _ = write!(out, "\n(A question to the boss, {state}.)\n");
            for (n, option) in (1..).zip(&q.options) {
                let _ = writeln!(out, "{n}. {option}");
            }
        }
        if let Some(q) = self.questions.iter().find(|q| q.answer == Some(c.id))
            && let Some(option) = q.picked.and_then(|n| q.options.get(usize::try_from(n).ok()?))
            && *option != c.body
        {
            let _ = write!(out, "\n(It takes the option: {option})\n");
        }
    }

    /// What is new, for a conversation that knows the rest.
    pub fn news(&self, wakes: &[Wake]) -> String {
        let mut out = format!("{}{}", again(wakes), maybe_seen(wakes));
        // the post itself again, or a piece it hears of for the first time
        let anew = wakes.iter().any(|w| w.why == Why::Said && w.comment.is_none());
        let Some(seen) = self.seen.filter(|_| !anew) else {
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
            self.elsewhere(&mut out);
            self.to_do(&mut out, wakes);
            return out;
        };
        let new: Vec<&Comment> = (self.comments.iter())
            .filter(|(c, w)| {
                let woke = wakes.iter().any(|w| says(w, c.id.0));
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
        if !again(wakes).is_empty() {
            self.place(&mut out);
        }
        if self.moderates()
            && (self.work.is_some() || wakes.iter().any(|w| matches!(w.why, Why::Idle | Why::Free | Why::Ready)))
        {
            self.others(&mut out);
        }
        self.elsewhere(&mut out);
        out
    }

    /// Everything it needs, for a conversation that starts, and what it is to look at.
    pub fn all(&self, wakes: &[Wake]) -> String {
        let mut out = format!("{}{}{}", again(wakes), maybe_seen(wakes), self.head());
        if self.moderates() {
            self.beginning(&mut out);
            let there = |m: &&Member| m.id.0 != self.me && !m.left && m.post.is_none_or(|p| p == self.post.id);
            let standing = self.members.iter().filter(there);
            let lines: Vec<String> =
                standing.map(|m| format!("- {}: {}\n", m.name, m.role.as_deref().unwrap_or("a member"))).collect();
            if !lines.is_empty() {
                let _ = write!(out, "\n# Members you can give work to\n\n{}", lines.concat());
            }
        }
        if self.moderates() || self.work.is_none() {
            self.said(&mut out, None);
        } else {
            // (what was written to it about the post itself)
            for (c, _) in self.comments.iter().filter(|(c, w)| w.is_none() && self.work != Some(c.id.0)) {
                if wakes.iter().any(|w| says(w, c.id.0)) {
                    self.comment(&mut out, c, false);
                }
            }
        }
        self.others(&mut out);
        if let Some(w) = self.piece() {
            self.branch(&mut out, w);
        }
        self.elsewhere(&mut out);
        self.to_do(&mut out, wakes);
        out
    }

    fn to_do(&self, out: &mut String, wakes: &[Wake]) {
        let said = wakes.iter().filter(|w| matches!(w.why, Why::Said | Why::Lost));
        let new: Vec<String> = said.filter_map(|w| w.comment).map(|id| id.to_string()).collect();
        if !new.is_empty() {
            let _ = write!(out, "\nNot dealt with yet: comment {}.\n", new.join(", "));
        }
        self.events(out, wakes);
        self.place(out);
    }

    /// Where its piece is, for an owner that goes on, or the post, for its moderator: what it noted down itself may
    /// be gone with its last run, and so is where its shell was.
    fn place(&self, out: &mut String) {
        const GO: &str = "Go there first: your commands may start in the project's folder again.";
        if let Some((_, _, folder)) = self.whole.as_ref().filter(|_| self.moderates()) {
            let _ = write!(out, "\nFiles for this post are changed only in the folder `{folder}`. {GO}\n");
        }
        let mine = self.piece().filter(|w| w.owner.0 == self.me && w.state != WorkState::Done);
        if let Some((id, folder)) = mine.and_then(|w| Some((w.id.0, w.branch.as_ref()?.folder.as_deref()?))) {
            let _ = write!(out, "\nFiles for piece {id} are changed only in the folder `{folder}`. {GO}\n");
        }
    }

    /// What happened to the post or the piece.
    fn events(&self, out: &mut String, wakes: &[Wake]) {
        if wakes.iter().any(|w| w.why == Why::Idle) {
            self.idle(out);
        }
        if wakes.iter().any(|w| w.why == Why::Free) {
            out.push_str(
                "\nThe post that was in the way in the project's folder has made room. Go on with this one now.\n",
            );
        }
        if wakes.iter().any(|w| w.why == Why::Ready) {
            out.push_str("\nThe post that this one waited for is solved, and its work is in the project. Go on now.\n");
        }
        for (comment, member, why) in &self.lost {
            if wakes.iter().any(|w| w.why == Why::Lost && w.comment == Some(*comment)) {
                let name = self.name(Id(*member));
                let _ = write!(
                    out,
                    "\nComment {comment} of the boss was for {name}, whose turns about it failed: {why}\nNobody has dealt \
                     with it. Do so yourself, or give it to someone who can.\n"
                );
            }
        }
        let Some(w) = self.piece() else { return };
        let (id, owner, has) = (w.id.0, self.name(w.owner), |why: Why| wakes.iter().any(|w| w.why == why));
        if has(Why::Starts) {
            let _ = write!(out, "\nPiece {id} is yours, and you can start.\n");
        }
        if has(Why::Done) {
            let what = match w.state {
                WorkState::Review => "Look at it, then merge it or say what is missing.",
                WorkState::Asking => "It can be merged once the question about it is settled.",
                WorkState::Done if self.works.iter().all(|w| w.state == WorkState::Done) => {
                    "All pieces are done. Look at the whole, then solve the post."
                }
                WorkState::Done => "Nobody is at another piece now.",
                _ => "It is not done any more: its owner is at it again.",
            };
            let _ = write!(out, "\n{owner} said that piece {id} ({}) is done. {}\n{what}\n", w.title, self.stands(w));
        }
        let gone = self.members.iter().any(|m| m.id == w.owner && m.left);
        if has(Why::Stuck) && gone && w.state != WorkState::Done {
            let _ = write!(
                out,
                "\n{owner}, who had piece {id} ({}), has left the project. {}\nTo have it done, start a new piece with \
                 another owner and drop this one; its branch is kept.\n",
                w.title,
                self.stands(w)
            );
        } else if has(Why::Stuck) && w.state == WorkState::Doing {
            let _ = write!(out, "\nPiece {id} ({}) is not done, and nobody is on it. {}\n", w.title, self.stands(w));
            if let Some(why) = &self.broke {
                let _ = writeln!(out, "The last turn about it failed: {why}");
            }
            out.push_str("See what is missing, and name the owner to go on, or drop the piece.\n");
        }
    }

    /// Nobody goes on with the post.
    fn idle(&self, out: &mut String) {
        out.push_str("\nThis post is not solved, and nobody is on it: no turn runs or waits, and nothing is asked.\n");
        for (member, why) in &self.failed {
            let _ = writeln!(out, "The last turn of {} failed: {why}", self.name(Id(*member)));
        }
        out.push_str(
            "Take it up: go on yourself, name who has to act, ask the boss with `quattro ask`, or solve it. If this \
             turn ends with none of these, the post stands still until the boss comes back to it.\n",
        );
    }
}

/// It is woken for what was said there.
fn says(wake: &Wake, comment: i64) -> bool {
    matches!(wake.why, Why::Said | Why::Lost) && wake.comment == Some(comment)
}

/// After a `quattro solve` that names a step for the boss which did not come with it.
pub const NO_TODO: &str = "The post is solved, but without a step for the boss: `--todo` was not among the options of \
     `quattro solve`, which all go on its first line, before the text. If one remains, run `quattro solve` again now \
     with the same line and `--todo`, without the text. Else you are done.";

/// Before a message that is given once more, when nobody knows whether it came the first time.
pub const MAYBE_SEEN: &str = "You may have seen this already: it was given to you before, and Quattro was not told \
     whether it reached you. If you did what it asks, do not do it twice.\n\n";

/// The same for a run, by what it is woken for.
fn maybe_seen(wakes: &[Wake]) -> String {
    let given: Vec<&Wake> = wakes.iter().filter(|w| w.maybe_seen).collect();
    if given.is_empty() {
        return String::new();
    }
    let comments: Vec<String> = given.iter().filter_map(|w| w.comment).map(|id| id.to_string()).collect();
    if given.len() == wakes.len() || comments.is_empty() {
        return MAYBE_SEEN.into();
    }
    MAYBE_SEEN.replacen("this", &format!("comment {}", comments.join(", ")), 1)
}

/// Before a run that follows a failed one, or one the boss stopped.
fn again(wakes: &[Wake]) -> &'static str {
    if wakes.iter().any(|w| w.cut) {
        "The boss stopped your last turn, and now lets you go on. First read what is new, and check what you had done \
         already; do not do it twice.\n\n"
    } else if wakes.iter().any(|w| w.tries > 0) {
        "Your last turn broke off. First check what you had done already (`quattro read` shows what you said), and do \
         not do it twice.\n\n"
    } else {
        ""
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{Engine, Ms, Origin, Rev};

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
                newer: None,
                news: false,
                fresh: 0,
                seen_at: None,
                state: PostState::Doing,
                error: None,
                retry_at: None,
                waits_for: None,
                result: None,
                todo: None,
                last: None,
                working: vec![],
                working_on: Default::default(),
                work: vec![],
                created_at: Ms(0),
                active_at: Ms(0),
                done_at: None,
            },
            comments: vec![comment(3, None, Some(7), "8000", None), comment(4, Some(3), None, "And a title?", None)],
            works: vec![],
            members: vec![member(7, "vic", None), member(8, "kai", Some("backend")), member(9, "rex", Some("tests"))],
            me: 7,
            work: None,
            seen: Some(3),
            broke: None,
            questions: vec![],
            failed: vec![],
            lost: vec![],
            held: vec![],
            whole: None,
            origin: None,
            joined: None,
            newer: None,
            joined_here: vec![],
            split_off: vec![],
            other_posts: vec![],
        }
    }

    fn wake(comment: Option<i64>, tries: i64) -> Wake {
        Wake { id: 1, comment, tries, why: Why::Said, cut: false, maybe_seen: false }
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
            stopped: false,
            result: None,
            done_at: None,
            dropped: false,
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
        // stopped at it: what was written about the post itself comes with it, and where it had been
        let mut t = split(8, Some(5), Some(8));
        t.works[0].branch = Some(crate::contract::Branch {
            name: "post-12/5".into(),
            into: "post-12/all".into(),
            folder: Some("/work/5".into()),
            files: 0,
            added: 0,
            removed: 0,
            merged: false,
            paths: vec![],
        });
        t.comments.push((Comment { id: Id(9), body: "And the buttons?".into(), ..t.comments[0].0.clone() }, None));
        let wakes = [Wake { why: Why::Starts, cut: true, ..wake(Some(5), 0) }, wake(Some(9), 0)];
        for told in [t.news(&wakes), t.all(&wakes)] {
            for part in
                ["The boss stopped your last turn", "And the buttons?", "only in the folder `/work/5`. Go there"]
            {
                assert!(told.contains(part), "{part}: {told}");
            }
        }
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
        assert!(told(WorkState::Done, Why::Done, None).contains("Nobody is at another"));
        let stuck = told(WorkState::Doing, Why::Stuck, Some("out of quota"));
        assert!(stuck.contains("nobody is on it") && stuck.contains("failed: out of quota"), "{stuck}");
        // (someone took it up since)
        assert!(!told(WorkState::Review, Why::Stuck, None).contains("nobody is on it"));
        // a new conversation of the moderator's gets who is there
        assert!(split(7, None, None).all(&[wake(None, 0)]).contains("- kai: backend\n- rex: tests\n"));
    }

    fn other_post(n: i64, title: &str, state: PostState, result: Option<&str>) -> Post {
        let result = result.map(Into::into);
        Post { id: Id(n), n, title: title.into(), body: format!("{title}?"), state, result, ..thread().post }
    }

    #[test]
    fn a_moderator_of_a_split_off_post_hears_where_it_came_from() {
        let mut t = thread();
        (t.comments, t.seen) = (vec![], None);
        t.post.origin = Some(Origin { post: Id(3), comment: Some(Id(21)) });
        t.post.body = "And links?".into();
        t.origin = Some(Beginning {
            post: other_post(3, "Emoji", PostState::Doing, None),
            branch: vec![
                comment(20, None, Some(8), "They count as two.", None).0,
                comment(21, Some(20), None, "And links?", None).0,
            ],
            members: vec![member(8, "mia", Some("tests"))],
        });
        t.other_posts = vec![other_post(3, "Emoji", PostState::Doing, None)];
        t.other_posts.push(other_post(2, "Colours", PostState::Done, Some("Blue")));
        let all = t.all(&[wake(None, 0)]);
        for part in [
            "Split off from post #3, comment 21.",
            "# Where it came from: post #3: Emoji",
            "From boss:\n\nEmoji?",
            "## Comment 20 there, from mia\n\nThey count as two.",
            "## Comment 21 there, from boss\n\n(This post's text.)",
            "# Other posts of the project\n\n- #3 Emoji. Open\n- #2 Colours. Solved: Blue\n",
        ] {
            assert!(all.contains(part), "{part}: {all}");
        }
        // a helper there hears only that it was split off
        t.me = 8;
        let all = t.all(&[wake(None, 0)]);
        assert!(all.contains("Split off from post #3") && !all.contains("Where it came from"), "{all}");
        // the old one's next turn
        let mut t = thread();
        t.split_off = vec![other_post(13, "Links", PostState::Done, Some("One each"))];
        let news = t.news(&[wake(Some(4), 0)]);
        assert!(news.ends_with("others are on it\n\n- #13 Links. Solved: One each\n"), "{news}");
    }

    #[test]
    fn a_question_reads_with_its_options_and_its_answer() {
        let mut t = split(7, Some(5), Some(9));
        t.comments.push(comment(10, Some(5), Some(7), "Bytes or characters?", Some(5)));
        t.comments.push(comment(11, Some(10), None, "But count emoji as one", Some(5)));
        t.questions = vec![Question {
            id: Id(10),
            rev: Rev(1),
            post: Id(1),
            work: Some(Id(5)),
            options: vec!["Bytes".into(), "Characters".into()],
            best: Some(1),
            state: QuestionState::Answered,
            picked: Some(1),
            answer: Some(Id(11)),
        }];
        let news = t.news(&[wake(Some(11), 0)]);
        assert!(news.contains("But count emoji as one\n\n(It takes the option: Characters)\n"), "{news}");
        assert!(t.whole().contains("(A question to the boss, answered.)\n1. Bytes\n2. Characters\n"));
    }

    #[test]
    fn a_moderator_is_told_when_nobody_goes_on() {
        let maybe = Wake { maybe_seen: true, ..wake(Some(4), 0) };
        assert!(thread().news(std::slice::from_ref(&maybe)).starts_with("You may have seen this already: "));
        assert!(thread().news(&[maybe, wake(Some(3), 0)]).starts_with("You may have seen comment 4 already: "));
        let idle = Wake { why: Why::Idle, ..wake(None, 0) };
        let mut t = split(7, None, Some(4));
        t.failed = vec![(8, "out of quota".into())];
        let news = t.news(std::slice::from_ref(&idle));
        for part in ["nobody is on it: no turn", "turn of kai failed: out of quota", "- Piece 5: Store. Owner: kai."] {
            assert!(news.contains(part), "{part}: {news}");
        }
        assert!(!news.contains("How long can it be?"), "it knows the post: {news}");
        assert!(t.news(&[Wake { cut: true, ..idle }]).starts_with("The boss stopped your last turn"));
        // an owner who left
        let mut t = split(7, Some(5), Some(9));
        t.members[1].left = true;
        let news = t.news(&[Wake { why: Why::Stuck, ..wake(Some(5), 0) }]);
        assert!(news.contains("kai, who had piece 5 (Store), has left the project."), "{news}");
        assert!(!t.all(&[]).contains("- kai: backend"));
    }

    /// What Quattro itself says is English, whatever the people write.
    #[test]
    fn quattros_own_words_are_ascii() {
        let member = member(7, "vic", Some("backend"));
        let project = Project {
            id: Id(1),
            rev: Rev(1),
            name: "demo".into(),
            path: "/demo".into(),
            missing: false,
            sections: vec![],
        };
        let rules = moderator_rules(&member, &project);
        assert!(rules.is_ascii() && new_rules(&rules).is_ascii());
        assert!(rules.contains("**vic**") && !rules.contains(['{', '}']));
        assert_ne!(version(&rules), version(&new_rules(&rules)));
        let rules = member_rules(&member, "nova", &project);
        assert!(rules.is_ascii() && !rules.contains(['{', '}']), "{rules}");
        assert!(rules.contains("**vic**: backend") && rules.contains("@nova"));
    }
}
