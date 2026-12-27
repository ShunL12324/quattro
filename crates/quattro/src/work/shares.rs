//! Compare worktrees across threads and notify owners once about overlapping changes.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::PoisonError;

use anyhow::Result;

use crate::app::App;
use crate::changes::{Changes, MAX_ROOTS, Placed, Root, Shared};
use crate::coded::Notice;
use crate::model::{Group, Shares};
use crate::store::Store;
use crate::tasks::CardStatus;

impl App {
    /// Tells two threads whose tasks change the same files, once: the owner of the one begun later is
    /// woken, the other reads it when next at work. Not where one waits on the other. And keeps what
    /// every two chats share, those and Headquarters too, for the app ([`App::shares`]).
    pub(super) fn warn_same_files(&self) -> Result<()> {
        let projects: Vec<Group> = self.db().groups()?.into_iter().filter(|g| g.project_id.is_none()).collect();
        let mut shared = HashMap::new();
        self.work
            .shares
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|id, _| projects.iter().any(|p| p.id == *id));
        for p in projects {
            // the open threads, each with its cards (their branches: `q/<card>-<slug>`)
            let mut threads = vec![];
            // Headquarters keeps every task it ever had: only the open ones count
            let own: HashSet<i64>;
            {
                let db = self.db();
                own = db.cards_light(p.id)?.iter().filter(|c| c.status != CardStatus::Done).map(|c| c.id).collect();
                for (id, title, w) in db.work_told(&p, true)? {
                    let cards: HashSet<i64> = db.cards_light(id)?.iter().map(|c| c.id).collect();
                    if !cards.is_empty() {
                        threads.push((id, title, w, cards));
                    }
                }
            }
            let hq = threads.len();
            if hq + usize::from(!own.is_empty()) < 2 {
                self.work.shares.lock().unwrap_or_else(PoisonError::into_inner).remove(&p.id);
                continue;
            }
            let of = |branch: &str| {
                let card = crate::changes::branch_card_id(branch)?;
                let thread = threads.iter().position(|(_, _, _, cards)| cards.contains(&card));
                thread.or_else(|| own.contains(&card).then_some(hq))
            };
            // (no repository: nothing to compare; one that cannot be read now: what was kept stands)
            let Ok(branches) = crate::changes::touched(Path::new(&p.cwd), |b| of(b).is_some()) else { continue };
            let mut files = vec![BTreeSet::new(); hq + 1];
            for (branch, changed) in &branches {
                if let Some(i) = of(branch) {
                    files[i].extend(changed.iter().cloned());
                }
            }
            let id = |i: usize| threads.get(i).map_or(p.id, |t| t.0);
            let mut shares: Vec<Shares> = (0..=hq)
                .flat_map(|j| (0..j).map(move |i| (i, j)))
                .map(|(i, j)| Shares {
                    threads: [id(i).min(id(j)), id(i).max(id(j))],
                    files: files[i].intersection(&files[j]).count(),
                })
                .filter(|s| s.files > 0)
                .collect();
            shares.sort_by_key(|s| s.threads);
            self.work.shares.lock().unwrap_or_else(PoisonError::into_inner).insert(p.id, shares);
            let linked = |i: usize, j: usize| {
                threads[i].2.after.contains(&threads[j].0) || threads[j].2.after.contains(&threads[i].0)
            };
            for (branch, changed) in branches {
                let Some(i) = of(&branch).filter(|i| *i != hq) else { continue };
                let others = |file: &String| {
                    let too = (0..threads.len()).filter(|&j| j != i && files[j].contains(file) && !linked(i, j));
                    too.map(|j| threads[j].0).collect::<Vec<_>>()
                };
                let both = changed.into_iter().map(|path| Shared { threads: others(&path), path });
                shared.insert((p.id, branch), both.filter(|s| !s.threads.is_empty()).collect::<Vec<_>>());
            }
            for (i, j) in (0..threads.len()).flat_map(|j| (0..j).map(move |i| (i, j))) {
                let (first, second) = (&threads[i], &threads[j]);
                let same: Vec<&str> = files[i].intersection(&files[j]).map(String::as_str).collect();
                if same.is_empty() || linked(i, j) || !self.db().told_same_files(first.0, second.0)? {
                    continue;
                }
                let later = Notice::same_files(&second.2.owner, true, (first.0, &first.1, &first.2.owner), &same);
                self.notify(second.0, later, &[&second.2.owner]);
                let earlier = Notice::same_files(&first.2.owner, false, (second.0, &second.1, &second.2.owner), &same);
                self.system_message(first.0, earlier);
            }
        }
        *self.work.shared.lock().unwrap_or_else(PoisonError::into_inner) = shared;
        Ok(())
    }

    /// The open chats of a project that change the same files, as last compared. (`db`: its caller
    /// holds the store already.)
    pub fn shares(&self, db: &Store, project_id: i64) -> Result<Vec<Shares>> {
        let kept = self.work.shares.lock().unwrap_or_else(PoisonError::into_inner).get(&project_id).cloned();
        let mut shares = kept.unwrap_or_default();
        if !shares.is_empty() {
            // (a thread may have been closed since)
            let threads = db.threads(project_id)?;
            let open = |id: &i64| *id == project_id || threads.iter().any(|t| t.id == *id && t.closed_at.is_none());
            shares.retain(|s| s.threads.iter().all(open));
        }
        Ok(shares)
    }

    /// Whose work each of the project's repositories is, seen from the chat `from`: those shown, and
    /// how many are not. An open thread's branches are always among them, and `from`'s own.
    pub fn placed<'a>(&self, project_id: i64, from: i64, changes: &'a Changes) -> Result<(Vec<Placed<'a>>, usize)> {
        let (open, cards) = {
            let db = self.db();
            let threads = db.threads(project_id)?;
            let open: HashSet<i64> = threads.iter().filter(|t| t.closed_at.is_none()).map(|t| t.id).collect();
            let chats: HashSet<i64> = threads.iter().map(|t| t.id).chain([project_id]).collect();
            let mut cards = HashMap::new();
            for id in changes.roots.iter().filter_map(Root::card) {
                if let Some(chat) = db.card_chat(id)?.filter(|chat| chats.contains(chat)) {
                    cards.insert(id, chat);
                }
            }
            (open, cards)
        };
        let shared = self.work.shared.lock().unwrap_or_else(PoisonError::into_inner);
        let mut out = vec![];
        for (at, root) in changes.roots.iter().enumerate() {
            let card = root.card().filter(|id| cards.contains_key(id));
            let thread = card.map(|id| cards[&id]).filter(|chat| *chat != project_id);
            if at >= MAX_ROOTS && !thread.is_some_and(|t| t == from || open.contains(&t)) {
                continue;
            }
            // (a thread may have been closed since the files were compared)
            let mut both = match thread {
                Some(t) if open.contains(&t) => shared.get(&(project_id, root.branch.clone())).cloned(),
                _ => None,
            }
            .unwrap_or_default();
            both.retain_mut(|s| {
                s.threads.retain(|t| open.contains(t));
                !s.threads.is_empty()
            });
            out.push(Placed { root, card, thread, shared: both });
        }
        let hidden = changes.roots_hidden + changes.roots.len() - out.len();
        Ok((out, hidden))
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use serde_json::json;

    use super::*;
    use crate::model::{BOSS, Event};
    use crate::work::tests::{Demo, demo};
    use crate::work::{To, tell_shares};

    /// A repository with a.txt and b.txt as the project's folder, and what makes a card's worktree there.
    fn repository(d: &Demo) -> (PathBuf, impl Fn(i64, &str) -> PathBuf) {
        let repo = d.home.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let at = repo.clone();
        let git = move |args: &[&str]| {
            let who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
            let out = crate::changes::git_output(&at, &[&who, args].concat()).unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "-q"]);
        for f in ["a.txt", "b.txt"] {
            std::fs::write(repo.join(f), "1\n").unwrap();
        }
        git(&["add", "."]);
        git(&["commit", "-qm", "one"]);
        d.app.db().sql(&format!("UPDATE groups SET cwd = '{}'", repo.to_string_lossy()));
        let tree = move |thread: i64, who: &str| {
            let card = d.app.create_card(thread, who, "Step", "", Some(who), None, &[]).unwrap().id;
            let dir = d.home.join(format!("t{card}"));
            git(&["worktree", "add", "-q", "-b", &format!("q/{card}-step"), &dir.to_string_lossy()]);
            dir
        };
        (repo, tree)
    }

    #[tokio::test]
    async fn the_app_is_told_which_chats_change_the_same_files() {
        let d = demo("shares");
        let (_, tree) = repository(&d);
        let to = To {
            title: "Header".into(),
            goal: "g".into(),
            owner: Some("mira".into()),
            after: vec![d.thread],
            ..To::default()
        };
        let second = d.app.open_thread(d.main, "lead", &to).unwrap().id;
        let (hq, one, two) = (tree(d.main, "june"), tree(d.thread, "kai"), tree(second, "mira"));
        let mut events = d.app.subscribe();
        let mut told = || {
            d.app.warn_same_files().unwrap();
            tell_shares(&d.app);
            let all = std::iter::from_fn(|| events.try_recv().ok());
            all.filter_map(|e| match e {
                Event::Shares { group_id, shares } => Some((group_id, shares)),
                _ => None,
            })
            .collect::<Vec<_>>()
        };
        std::fs::write(one.join("a.txt"), "2\n").unwrap();
        std::fs::write(hq.join("b.txt"), "2\n").unwrap();
        assert_eq!(told(), vec![], "different files");
        for f in ["a.txt", "b.txt"] {
            std::fs::write(two.join(f), "3\n").unwrap();
        }
        std::fs::write(one.join("b.txt"), "2\n").unwrap();
        let pair = |a, b, files| Shares { threads: [a, b], files };
        // the two threads too, although one waits on the other
        let all = vec![pair(d.main, d.thread, 1), pair(d.main, second, 1), pair(d.thread, second, 2)];
        assert_eq!(told(), vec![(d.main, all.clone())]);
        assert_eq!(d.app.shares(&d.app.db(), d.main).unwrap(), all, "what the lists carry");
        assert_eq!(told(), vec![], "nothing changed");
        d.app.close_thread(second, "mira", "done", true).unwrap();
        assert_eq!(told(), vec![(d.main, vec![all[0].clone()])], "a closed thread is near nobody");
        let card = d.app.db().cards_light(d.main).unwrap()[0].id;
        d.app.db().sql(&format!("UPDATE cards SET status = 'done' WHERE id = {card}"));
        assert_eq!(told(), vec![(d.main, vec![])], "nor does a finished task of Headquarters count");
    }

    #[tokio::test]
    async fn two_threads_that_change_the_same_files_are_told_once() {
        let d = demo("files");
        let (repo, tree) = repository(&d);
        let to = To { title: "Header".into(), goal: "g".into(), owner: Some("mira".into()), ..To::default() };
        let second = d.app.open_thread(d.main, "lead", &to).unwrap().id;
        let (one, two) = (tree(d.thread, "kai"), tree(second, "mira"));
        d.quiet();
        std::fs::write(one.join("a.txt"), "2\n").unwrap();
        std::fs::write(two.join("b.txt"), "2\n").unwrap();
        d.app.warn_same_files().unwrap();
        assert_eq!(d.woken(), Vec::<String>::new(), "different files");
        // one committed, the other not
        let commit = ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "two"];
        assert!(crate::changes::git_output(&one, &commit).unwrap().status.success());
        std::fs::write(two.join("a.txt"), "3\n").unwrap();
        d.app.warn_same_files().unwrap();
        assert_eq!(d.since(), ["mira"], "the owner of the one begun later is woken");
        let last = |thread| d.app.db().messages(thread, 0, None, 200).unwrap().pop().unwrap().meta.unwrap();
        assert_eq!(
            (&last(second)["params"]["files"], &last(second)["params"]["thread"]),
            (&json!(["a.txt"]), &json!(d.thread))
        );
        assert_eq!(last(d.thread)["params"]["thread"], second, "the other is told too");

        // what the app is told: whose branch each is, and the files both change
        let changes = d.app.changes.get(d.main, repo.clone(), true).await.unwrap().changes;
        let placed = |from| {
            let (roots, hidden) = d.app.placed(d.main, from, &changes).unwrap();
            assert_eq!(hidden, 0);
            let mut out: Vec<_> = roots.iter().map(|p| (p.thread, p.card.is_some(), p.shared.clone())).collect();
            out.sort_by_key(|p| p.0);
            out
        };
        let both = |with| vec![Shared { path: "a.txt".into(), threads: vec![with] }];
        let mut expected =
            vec![(None, false, vec![]), (Some(d.thread), true, both(second)), (Some(second), true, both(d.thread))];
        assert_eq!(placed(d.main), expected);
        d.app.close_thread(second, "mira", "done", true).unwrap();
        (expected[1].2, expected[2].2) = (vec![], vec![]);
        assert_eq!(placed(d.main), expected, "a closed thread keeps its branch and is in nobody's way");
        d.app.reopen_thread(second, BOSS).unwrap();
        // more than are shown: an open thread's branch is, wherever it stands
        let (own, folder): (Vec<_>, Vec<_>) = changes.roots.iter().cloned().partition(|r| r.kind == "worktree");
        let many = vec![folder[0].clone(); MAX_ROOTS + 5].into_iter().chain(own).collect();
        let many = Changes { roots: many, roots_hidden: 1 };
        let (roots, hidden) = d.app.placed(d.main, d.main, &many).unwrap();
        assert_eq!((roots.len(), hidden), (MAX_ROOTS + 2, 6));
        d.quiet();
        d.app.warn_same_files().unwrap();
        assert_eq!(d.woken(), Vec::<String>::new(), "once");
    }
}
