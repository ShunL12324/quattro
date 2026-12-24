//! What the store keeps of the boss's phone, and what is due there. A part of `store`: nothing here gives a row a
//! new `rev`, as no client shows it.

use rusqlite::params;
use serde::{Deserialize, Serialize};

use super::{POST, QUESTION, Sql, Store, Tx, all, post, question};
use crate::contract::{Id, Post, PostState, Question, QuestionState};
use crate::wechat::ilink::Account;

/// How the core stands with the phone. All of it survives a new core.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub account: Option<Account>,
    pub on: bool,
    /// The account must be connected again.
    pub expired: bool,
    /// The core's own words are English, not Chinese.
    pub english: bool,
    /// Where the stream goes on.
    pub cursor: String,
    /// Since when it is on: what the boss wrote or what ended before is left alone.
    pub since: i64,
    /// With what the boss's last message lets us send, when it came, how many went out since, and whether WeChat
    /// takes no more.
    pub reply_token: Option<String>,
    pub heard_at: i64,
    pub sent: i64,
    pub closed: bool,
    /// The boss's last messages: one that comes again is known.
    pub recent: Vec<String>,
    /// The project last used.
    pub project: Option<i64>,
    /// Posts named in the conversation, the last one last.
    pub named: Vec<i64>,
    /// Our own messages by WeChat's id, with the posts in them: a quote may bring no more than the id.
    pub echoes: Vec<(String, Vec<i64>)>,
    pub kept: Option<Kept>,
    /// The post the boss's last text went into, and when.
    pub went: Option<(i64, i64)>,
}

/// What the boss sent, while it is not known where it belongs.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Kept {
    pub at: i64,
    pub text: String,
    /// Links.
    pub files: Vec<String>,
}

/// The newest `max` stay.
pub fn remember<T: PartialEq>(list: &mut Vec<T>, one: T, max: usize) {
    list.retain(|o| *o != one);
    list.push(one);
    if list.len() > max {
        list.remove(0);
    }
}

/// Something that waits for the boss, or that they want to know.
#[derive(Clone, Debug)]
pub struct Item {
    /// Names this one time: a post solved again is another.
    pub key: String,
    pub post: Post,
    /// The project's name.
    pub project: String,
    pub what: What,
}

#[derive(Clone, Debug)]
pub enum What {
    /// With its text.
    Asks(Question, String),
    Stopped,
    /// The project's folder is gone: with this post so many stand still.
    Missing(usize),
    Solved,
}

impl Store {
    pub fn phone<T>(&self, f: impl FnOnce(&mut State) -> T) -> Sql<T> {
        self.write(|tx| tx.phone(f))
    }
}

impl Tx<'_> {
    pub fn phone<T>(&self, f: impl FnOnce(&mut State) -> T) -> Sql<T> {
        let before: String = self.one("select state from wechat", [], |r| r.get(0))?.unwrap_or_default();
        let mut state = serde_json::from_str(&before).unwrap_or_default();
        let out = f(&mut state);
        let after = serde_json::to_string(&state).map_err(|e| rusqlite::Error::ToSqlConversionFailure(e.into()))?;
        if after != before {
            self.tx.execute("insert or replace into wechat (id, state) values (1, ?1)", [after])?;
        }
        Ok(out)
    }

    /// `shown`: the boss read it on the phone, so that what they write there may be about it.
    pub fn tell_phone(&self, key: &str, shown: bool) -> Sql<()> {
        let sql = "insert into told (key, shown) values (?1, ?2) on conflict do update set shown = max(shown, ?2)";
        self.tx.execute(sql, params![key, shown]).map(drop)
    }

    fn told(&self, key: &str) -> Sql<Option<bool>> {
        self.one("select shown from told where key = ?1", [key], |r| r.get(0))
    }

    /// All that waits for the boss, questions first.
    pub fn waits_for_boss(&self) -> Sql<Vec<Item>> {
        let projects = self.projects()?;
        let posts = all(&self.tx, &format!("{POST} where p.closed_at is null order by p.id"), [], post)?;
        let questions = all(&self.tx, &format!("{QUESTION} where state = 'open' order by id"), [], question)?;
        let project = |p: &Post| projects.iter().find(|x| x.id == p.project);
        let item = |post: &Post, key: String, what: What| {
            let project = project(post).map(|x| x.name.clone()).unwrap_or_default();
            Item { key, post: post.clone(), project, what }
        };
        let mut items = Vec::new();
        for q in questions {
            if let (Some(post), Some(c)) = (posts.iter().find(|p| p.id == q.post), self.comment(q.id.0)?) {
                items.push(item(post, format!("q{}", q.id.0), What::Asks(q, c.body)));
            }
        }
        let mut missing: Vec<Item> = Vec::new();
        for post in posts.iter().filter(|p| p.state == PostState::Halted) {
            if self.stopped_by_boss(post.id.0)? {
                continue;
            }
            if project(post).is_some_and(|p| p.missing) {
                match missing.iter_mut().find(|i| i.post.project == post.project) {
                    Some(Item { what: What::Missing(n), .. }) => *n += 1,
                    _ => missing.push(item(post, format!("m{}", post.project.0), What::Missing(1))),
                }
                continue;
            }
            let run = self.last_run(post.id)?.0;
            items.push(item(post, format!("h{}:{run}", post.id.0), What::Stopped));
        }
        items.extend(missing);
        Ok(items)
    }

    /// The post's last run, and when it ended.
    fn last_run(&self, post: Id) -> Sql<(i64, i64)> {
        let sql = "select ifnull(max(t.id), 0), ifnull(max(t.ended_at), 0) from turn t join session s
            on s.id = t.session where s.post = ?1";
        Ok(self.one(sql, [post], |r| Ok((r.get(0)?, r.get(1)?)))?.unwrap_or_default())
    }

    /// What the boss was not told on the phone, and did not see elsewhere.
    pub fn due(&self, since: i64) -> Sql<Vec<Item>> {
        // (gone again later, it is told again)
        let sql = "delete from told where key in (select 'm' || id from project where not missing)";
        self.tx.execute(sql, [])?;
        let mut due = Vec::new();
        for item in self.waits_for_boss()? {
            let since = match &item.what {
                What::Asks(q, _) => self.comment(q.id.0)?.map_or(0, |c| c.created_at.0),
                What::Stopped => self.last_run(item.post.id)?.1,
                _ => i64::MAX,
            };
            if self.told(&item.key)?.is_none() && item.post.seen_at.is_none_or(|at| at.0 < since) {
                due.push(item);
            }
        }
        let sql = format!(
            "{POST} where p.closed_at > ?1 and p.author is null and p.joined is null
                and ifnull(p.seen_at, -1) < p.closed_at
                and not exists (select 1 from told where key = 'd' || p.id || ':' || p.closed_at) order by p.closed_at"
        );
        for post in all(&self.tx, &sql, [since], post)? {
            let project = self.project(post.project.0)?.map(|p| p.name).unwrap_or_default();
            let key = format!("d{}:{}", post.id.0, post.done_at.map_or(0, |at| at.0));
            due.push(Item { key, post, project, what: What::Solved });
        }
        Ok(due)
    }

    /// What waits for the boss and was shown on the phone.
    pub fn shown_waiting(&self) -> Sql<Vec<Item>> {
        let mut shown = Vec::new();
        for item in self.waits_for_boss()? {
            if self.told(&item.key)? == Some(true) {
                shown.push(item);
            }
        }
        Ok(shown)
    }

    pub fn open_questions(&self, post: i64) -> Sql<Vec<Question>> {
        Ok(self.questions(post)?.into_iter().filter(|q| q.state == QuestionState::Open).collect())
    }

    /// Posts at work, the last active first.
    pub fn at_work(&self) -> Sql<Vec<Post>> {
        let posts = all(&self.tx, &format!("{POST} where p.closed_at is null order by p.active_at desc"), [], post)?;
        Ok(posts.into_iter().filter(|p| p.state == PostState::Doing).collect())
    }

    pub fn post_numbered(&self, project: i64, n: i64) -> Sql<Option<Post>> {
        self.one(&format!("{POST} where p.project = ?1 and p.n = ?2"), [project, n], post)
    }

    /// Where the boss last wrote.
    pub fn last_used_project(&self) -> Sql<Option<i64>> {
        let sql = "select project from (select project, created_at from listed_post where author is null union all
            select p.project, c.created_at from comment c join listed_post p on p.id = c.post where c.author is null)
            order by created_at desc limit 1";
        self.one(sql, [], |r| r.get(0))
    }
}
