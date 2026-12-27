//! Leftover tracking actions: scanning processes and temp folders, registering items and cleanup.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::PoisonError;

use anyhow::{Context, Result, anyhow, bail};

use super::App;
use crate::model::{BOSS, Member};

impl App {
    /// Every process on this computer, with whose it is (a scan).
    pub fn processes(&self) -> Vec<crate::runtime::leftovers::Proc> {
        let sessions: Vec<_> = {
            let db = self.db();
            let groups = db.groups().unwrap_or_default();
            groups
                .iter()
                .flat_map(|g| db.members(g.id).unwrap_or_default())
                .filter(|m| crate::engine::Engine::parse(&m.engine) == Some(crate::engine::Engine::Claude))
                .filter_map(|m| Some((m.session_id?, (m.group_id, m.name))))
                .collect()
        };
        crate::engine::processes(&self.cfg.home, &sessions)
    }

    /// What the group's members (or one of them) left behind: processes still running on this
    /// computer (a scan: tens to hundreds of milliseconds), registered items, temp files.
    pub fn leftovers(&self, group_id: i64, member: Option<&str>) -> Result<Vec<crate::runtime::leftovers::Leftovers>> {
        use crate::runtime::leftovers::{Leftovers, found, temp, temp_dir};
        let now = crate::model::unix_now();
        let procs = self.processes();
        let mut by_member = self.by_current_name(group_id, found(&procs, group_id, now));
        let (rows, members) = {
            let db = self.db();
            (db.leftover_rows(group_id, member)?, db.members(group_id)?)
        };
        let mut out: Vec<Leftovers> = vec![];
        let entry = |out: &mut Vec<Leftovers>, name: &str| -> usize {
            match out.iter().position(|l| l.member == name) {
                Some(i) => i,
                None => {
                    out.push(Leftovers { member: name.to_string(), ..Default::default() });
                    out.len() - 1
                }
            }
        };
        for r in rows {
            let i = entry(&mut out, &r.item.member);
            match r.process {
                // a kept process: its mark goes onto the running one (a mark outlives it by nothing)
                Some((pid, started)) => {
                    let alive = by_member
                        .get_mut(&r.item.member)
                        .and_then(|list| list.iter_mut().find(|f| f.pid == pid && f.start == started));
                    match alive {
                        Some(f) => f.keep = r.item.keep.clone(),
                        None => {
                            let _ = self.db().clear_leftover(group_id, r.item.id);
                        }
                    }
                }
                None => out[i].items.push(r.item),
            }
        }
        for (name, list) in by_member.drain() {
            if member.is_none_or(|m| m == name) {
                let i = entry(&mut out, &name);
                out[i].processes = list;
            }
        }
        for m in members.iter().filter(|m| member.is_none_or(|x| x == m.name)) {
            if let Some(t) = temp(&temp_dir(&self.cfg.home, m.id)) {
                let i = entry(&mut out, &m.name);
                out[i].temp = Some(t);
            }
        }
        out.retain(|l| !l.processes.is_empty() || !l.items.is_empty() || l.temp.is_some());
        out.sort_by(|a, b| a.member.cmp(&b.member));
        Ok(out)
    }

    /// What a member left that is not kept, without what its running turn has in flight.
    pub(super) fn open_leftovers(&self, group_id: i64, member: &Member) -> Vec<String> {
        let busy_since = {
            let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
            running.get(&member.id).map(|h| h.run_id)
        }
        .and_then(|run| self.db().run(run).ok())
        .and_then(|r| chrono::DateTime::parse_from_rfc3339(&r.started_at).ok())
        .map(|t| crate::model::unix(t.timestamp()));
        match self.leftovers(group_id, Some(&member.name)) {
            Ok(list) => list
                .into_iter()
                .flat_map(|mut l| {
                    l.processes.retain(|p| busy_since.is_none_or(|t| p.start < t));
                    l.open()
                })
                .collect(),
            Err(e) => {
                eprintln!("quattro: looking for leftovers: {e:#}");
                vec![]
            }
        }
    }

    /// Processes by the member's name now: they carry the one it had when its turn began.
    pub fn by_current_name(
        &self,
        group_id: i64,
        found: HashMap<String, Vec<crate::runtime::leftovers::Found>>,
    ) -> HashMap<String, Vec<crate::runtime::leftovers::Found>> {
        let db = self.db();
        let mut out: HashMap<String, Vec<_>> = HashMap::new();
        for (name, list) in found {
            let name = db.member_by_name(group_id, &name).map_or(name, |m| m.name);
            out.entry(name).or_default().extend(list);
        }
        out
    }

    /// Registers something a member left where the daemon cannot see it.
    pub fn add_leftover(
        &self,
        group_id: i64,
        by: &str,
        what: &str,
        place: &str,
        undo: &str,
        card: Option<i64>,
    ) -> Result<crate::runtime::leftovers::Item> {
        if by != BOSS {
            self.member(group_id, by)?;
        }
        if what.trim().is_empty() {
            bail!("say what it is");
        }
        let id = self.db().add_leftover(group_id, by, what.trim(), place.trim(), undo.trim(), card)?;
        let row = self.db().leftover_rows(group_id, Some(by))?.into_iter().find(|r| r.item.id == id);
        Ok(row.context("the leftover just registered is gone")?.item)
    }

    /// `keep` (with why), `clear` or `stop` a leftover: `ID` (registered) or `pPID` (a process).
    pub fn leftover_action(&self, group_id: i64, by: &str, id: &str, action: &str, why: &str) -> Result<String> {
        if by != BOSS {
            self.member(group_id, by)?;
        }
        let pid = id
            .strip_prefix('p')
            .map(str::parse::<u32>)
            .transpose()
            .map_err(|_| anyhow!("{id:?}: a process is p<PID>"))?;
        let found = |pid: u32| -> Result<crate::runtime::leftovers::Found> {
            self.leftovers(group_id, None)?.into_iter().flat_map(|l| l.processes).find(|f| f.pid == pid).ok_or_else(
                || anyhow!("no process {pid} left by this project's members (`quattro leftover` lists them)"),
            )
        };
        match (action, pid) {
            ("keep", _) if why.trim().is_empty() => bail!("say why it stays (`keep ID \"needed for #card-N\"`)"),
            ("keep", Some(pid)) => {
                let f = found(pid)?;
                self.db().keep_process(group_id, &f.member, f.pid, f.start, &f.name, why.trim())?;
                Ok(format!("kept {}: {}", crate::runtime::leftovers::describe_proc(&f), why.trim()))
            }
            ("keep", None) => {
                self.db().keep_leftover(group_id, item_id(id)?, why.trim())?;
                Ok(format!("kept {id}: {}", why.trim()))
            }
            ("clear", None) => {
                self.db().clear_leftover(group_id, item_id(id)?)?;
                Ok(format!("cleared {id}"))
            }
            ("clear", Some(_)) => bail!("a running process is not cleared: `stop` it, or `keep` it with a reason"),
            ("stop", Some(pid)) => {
                let f = found(pid)?;
                let n = crate::runtime::leftovers::stop(&self.processes(), group_id, f.pid)?;
                Ok(format!(
                    "stopped {} ({n} processes with what it started)",
                    crate::runtime::leftovers::describe_proc(&f)
                ))
            }
            ("stop", None) => bail!("only a process is stopped (p<PID>); a registered item is `clear`ed once removed"),
            (other, _) => bail!("unknown action {other:?} (keep, clear, stop)"),
        }
    }

    /// After a card is done: its assignee is told what it still has (in the background: a scan).
    pub(super) fn check_leftovers_on_done(self: &Arc<Self>, group_id: i64, card: i64, member: Member) {
        let app = self.clone();
        tokio::task::spawn_blocking(move || {
            let items = app.open_leftovers(group_id, &member);
            if !items.is_empty() {
                let notice = crate::coded::Notice::leftovers_on_done(card, &member.name, &items);
                app.notify(group_id, notice, &[&member.name]);
            }
        });
    }
}

/// A registered leftover's id (`3` or `#3`).
fn item_id(id: &str) -> Result<i64> {
    id.trim_start_matches('#')
        .parse()
        .map_err(|_| anyhow!("{id:?} is not a leftover id (a number, or p<PID> for a process)"))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::app::Config;
    use crate::store::{CardPatch, MemberConfig, Store};

    /// Registered leftovers: kept with a reason or cleared; a card done while its assignee still has
    /// one wakes the assignee; a dismissed member's go to the lead.
    #[tokio::test(flavor = "multi_thread")]
    async fn leftovers_are_named_when_a_card_is_done_and_on_dismissal() {
        let home = std::env::temp_dir().join(format!("quattro-leftovers-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "otto", false, &claude).unwrap();
            g
        };
        assert!(app.add_leftover(g.id, "stranger", "x", "", "", None).is_err());
        let a = app.add_leftover(g.id, "otto", "qshot loop in iTerm", "mac", "pkill -f qshot", None).unwrap();
        let b = app.add_leftover(g.id, "otto", "test daemon", "mac", "", Some(1)).unwrap();
        assert!(app.leftover_action(g.id, "otto", &a.id.to_string(), "keep", " ").is_err(), "keep needs a reason");
        app.leftover_action(g.id, "otto", &b.id.to_string(), "keep", "needed for #card-2").unwrap();
        assert!(app.leftover_action(g.id, "otto", "p1", "clear", "").is_err());
        let mine = app.leftovers(g.id, Some("otto")).unwrap();
        assert_eq!(mine[0].items.len(), 2);

        // the card is done: otto is woken with what is not kept
        let card = app.create_card(g.id, "lead", "t", "", Some("otto"), None, &[]).unwrap();
        let done = CardPatch { status: Some(crate::tasks::CardStatus::Done), ..Default::default() };
        app.update_card(g.id, BOSS, card.id, done).unwrap();
        let notice = async {
            loop {
                let found = app
                    .db()
                    .messages(g.id, 0, None, 50)
                    .unwrap()
                    .into_iter()
                    .find(|m| m.meta.as_ref().is_some_and(|v| v["code"] == "leftovers_on_done"));
                if let Some(m) = found {
                    return m;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        };
        let m = tokio::time::timeout(std::time::Duration::from_secs(10), notice).await.expect("a notice");
        assert_eq!(m.mentions, ["otto"]);
        assert!(m.text.contains("qshot loop in iTerm on mac (undo: pkill -f qshot)"), "{}", m.text);
        assert!(!m.text.contains("test daemon"), "kept ones are not named: {}", m.text);

        // cleared: nothing left to name; dismissed with one left: the lead is told
        app.leftover_action(g.id, "otto", &a.id.to_string(), "clear", "").unwrap();
        app.leftover_action(g.id, "otto", &b.id.to_string(), "keep", "").unwrap_err();
        app.add_leftover(g.id, "otto", "a login item", "this PC", "remove it in Settings", None).unwrap();
        let tmp = crate::runtime::leftovers::temp_dir(&home, app.member(g.id, "otto").unwrap().id);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("x"), "1").unwrap();
        app.dismiss(g.id, "lead", "otto").unwrap();
        let told = app
            .db()
            .messages(g.id, 0, None, 50)
            .unwrap()
            .into_iter()
            .find(|m| m.meta.as_ref().is_some_and(|v| v["code"] == "leftovers_on_dismiss"));
        let told = told.expect("the lead is told");
        assert_eq!(told.mentions, ["lead"]);
        assert!(told.text.contains("a login item on this PC (undo: remove it in Settings)"), "{}", told.text);
        assert!(!tmp.exists(), "its temp folder goes");
        let _ = std::fs::remove_dir_all(home);
    }
}
