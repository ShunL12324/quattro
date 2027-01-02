//! Task card actions: creating, updating, ticking checkpoints, unblocking and notifications.

use anyhow::{Result, bail};
use serde_json::json;
use std::sync::PoisonError;

use super::App;
use crate::coded::coded;
use crate::model::{BOSS, Card, Event};
use crate::store::{CardPatch, Store};
use crate::tasks::CardStatus;

impl App {
    #[expect(
        clippy::too_many_arguments,
        reason = "keep the optional parent and prerequisites explicit alongside the new card fields"
    )]
    pub fn create_card(
        &self,
        group_id: i64,
        by: &str,
        title: &str,
        body: &str,
        assignee: Option<&str>,
        parent: Option<i64>,
        after: &[i64],
    ) -> Result<Card> {
        if title.trim().is_empty() {
            bail!("the card needs a title");
        }
        let assignee = assignee.filter(|a| !a.is_empty());
        let mut handoff = None;
        let card = self.change_cards(group_id, by, |db| {
            let (card, message) = db.create_card(group_id, title.trim(), body, assignee, by, parent, after)?;
            handoff = message;
            Ok(card)
        })?;
        if let Some(handoff) = handoff {
            self.emit(Event::Message { group_id, message: handoff.message });
            if let Some(member) = handoff.revived {
                self.emit_member(&member);
            }
            if let Some(id) = handoff.recipient {
                self.deliver_live(group_id, &[id]);
                self.wake.notify_one();
            }
        }
        Ok(card)
    }

    /// Changes a card as `by` asks. The lead and the boss (or `quattro merge`, as one of them) close
    /// any card, its assignee one with nothing to merge. A card given to someone else wakes them,
    /// and tells them what it still waits on; a closed card opened again wakes its assignee.
    pub fn update_card(&self, group_id: i64, by: &str, id: i64, mut patch: CardPatch) -> Result<Card> {
        if let Some(a) = patch.assignee.as_mut().filter(|a| !a.is_empty()) {
            *a = self.member(group_id, a)?.name;
        }
        let lead = self.db().lead(group_id)?.name;
        if patch.dropped.is_some() {
            self.require_planner(group_id, by)?;
        }
        let before = self.db().card(group_id, id)?;
        let member_closing = patch.status == Some(CardStatus::Done) && by != BOSS && by != lead;
        let check_owner = |card: &Card| -> Result<()> {
            if card.assignee.as_deref() != Some(by) {
                return Err(coded(
                    "card_done_lead_only",
                    json!({ "card": id, "lead": lead }),
                    format!("#card-{id} is not yours: its assignee or @{lead} closes it"),
                ));
            }
            Ok(())
        };
        if member_closing && before.status != CardStatus::Done {
            check_owner(&before)?;
            let cwd = self.db().group(group_id)?.cwd;
            if let Some(branch) = crate::checks::facts::unmerged(std::path::Path::new(&cwd), id)? {
                return Err(coded(
                    "card_done_unmerged",
                    json!({ "card": id, "branch": branch, "lead": lead }),
                    format!(
                        "#card-{id} has work on {branch} that is not merged, and merging closes it: hand it back to \
                         @{lead} (what you did, how you checked it), who runs quattro merge {id}"
                    ),
                ));
            }
        }
        let (before, card) = self.change_cards(group_id, by, |db| {
            let current = db.card(group_id, id)?;
            if member_closing && current.status != CardStatus::Done {
                check_owner(&current)?;
                if before.status == CardStatus::Done {
                    bail!("#card-{id} was reopened; try closing it again");
                }
            }
            Ok((current, db.update_card(group_id, id, &patch)?))
        })?;
        // given to someone else: they are told, and what it still waits on
        if let Some(to) = card.assignee.as_deref()
            && patch.assignee.is_some()
            && before.assignee.as_deref() != Some(to)
            && to != by
            && card.status != CardStatus::Done
        {
            let unfinished = crate::work::prompts::not_finished(&card, &self.db().cards(group_id)?);
            let mut notice = crate::coded::Notice::card_assigned_early(card.id, &card.title, to, unfinished);
            if !patch.facts.is_empty() {
                notice.params["facts"] = json!(patch.facts);
            }
            self.notify(group_id, notice, &[to]);
        } else if let Some(to) = card.assignee.as_deref()
            && before.status == CardStatus::Done
            && card.status != CardStatus::Done
            && to != by
        {
            self.notify(group_id, crate::coded::Notice::card_reopened(card.id, &card.title, to, by), &[to]);
        }
        if by != lead
            && before.assignee.as_deref() == Some(by)
            && card.assignee.as_deref() == Some(lead.as_str())
            && card.status != CardStatus::Done
        {
            self.emit(Event::HandedBack { group_id, card: card.id, member: by.into() });
        }
        // started while its assignee works: that turn works on it (its tokens count for the card)
        if patch.status == Some(CardStatus::Doing)
            && card.children.is_empty()
            && let Some(owner) = card.assignee.as_deref()
        {
            let member = self.member(group_id, owner)?;
            let run = self.running.lock().unwrap_or_else(PoisonError::into_inner).get(&member.id).map(|h| h.run_id);
            if let Some(run) = run.filter(|r| *r > 0) {
                self.db().set_run_card(run, Some(card.id))?;
            }
        }
        Ok(card)
    }

    /// Ticks checkpoints of a card (crate::work::tick). Wakes nobody.
    pub fn tick(
        &self,
        group_id: i64,
        by: &str,
        card: Option<i64>,
        tick: &crate::tasks::checkpoints::Tick,
    ) -> Result<Card> {
        self.change_cards(group_id, by, |db| crate::work::tick(db, group_id, by, card, tick))
    }

    /// Changes cards, then tells the app about every card that changed with it (a parent follows
    /// its subtasks; cards waiting on one that is done are free), and wakes whom it concerns:
    /// - a card done that was the last one another waited on: that card's assignee may start (no
    ///   assignee: the lead is told). One who has begun is woken only when nothing else goes on;
    /// - a parent done because its last subtask is: the lead checks the result;
    /// - a card dropped that its assignee had begun: they stop.
    pub(crate) fn change_cards<T>(
        &self,
        group_id: i64,
        by: &str,
        change: impl FnOnce(&Store) -> Result<T>,
    ) -> Result<T> {
        let (before, changed, after, lead) = {
            let db = self.db();
            let before = db.cards(group_id)?;
            let changed = change(&db)?;
            (before, changed, db.cards(group_id)?, db.lead(group_id)?.name)
        };
        self.emit_cards(changed_cards(&before, &after));
        let old = |id: i64| before.iter().find(|c| c.id == id);
        let finished: Vec<&Card> = after
            .iter()
            .filter(|c| c.status == CardStatus::Done && old(c.id).is_some_and(|o| o.status != CardStatus::Done))
            .collect();
        // what the assignee still has running or registered (a card's own work, not its subtasks')
        if let (Some(app), Ok(_)) = (self.me.upgrade(), tokio::runtime::Handle::try_current()) {
            for done in finished.iter().filter(|c| c.children.is_empty()) {
                let member = done.assignee.as_deref().and_then(|a| self.member(group_id, a).ok());
                if let Some(m) = member {
                    app.check_leftovers_on_done(group_id, done.id, m);
                }
            }
        }
        for done in &finished {
            let begun = old(done.id).is_some_and(|o| o.status == CardStatus::Doing);
            if let Some(reason) = &done.dropped {
                if let Some(who) = done.assignee.as_deref().filter(|w| begun && done.children.is_empty() && *w != by) {
                    let notice = crate::coded::Notice::card_dropped(done.id, &done.title, who, by, reason);
                    self.notify(group_id, notice, &[who]);
                }
            } else if !done.children.is_empty() {
                self.notify(group_id, crate::coded::Notice::card_children_done(done.id, &done.title, &lead), &[&lead]);
            }
        }
        // a card freed by several finishing at once is announced once, naming the first of them
        let mut freed = std::collections::HashSet::new();
        for done in &finished {
            for c in after.iter().filter(|c| done.unblocks.contains(&c.id)) {
                let was_waiting = old(c.id).is_some_and(|o| !o.waiting_on.is_empty());
                if c.status == CardStatus::Done || !c.waiting_on.is_empty() || !was_waiting || !freed.insert(c.id) {
                    continue;
                }
                let who = c.assignee.as_deref();
                if let Some(who) = who.filter(|_| c.status == CardStatus::Doing) {
                    // At work, or handed in: news. (A turn that ends with the card still open is
                    // reminded of it: Store::remind_ready.)
                    let busy = c.open.is_some()
                        || self.member(group_id, who).is_ok_and(|m| {
                            self.running.lock().unwrap_or_else(PoisonError::into_inner).contains_key(&m.id)
                        });
                    let notice = crate::coded::Notice::card_free(done, c.id, &c.title, who);
                    self.notify(group_id, notice, if busy { &[] } else { std::slice::from_ref(&who) });
                    continue;
                }
                let notice = crate::coded::Notice::card_ready(done, c.id, &c.title, who);
                self.notify(group_id, notice, &[who.unwrap_or(&lead)]);
            }
        }
        self.waiting_changed(group_id);
        Ok(changed)
    }

    /// Puts closed cards away, or takes them back (`Store::archive_cards`): those named, and all before a
    /// card or closed before a day (`before`; not the subtasks of an open card, which still show how
    /// far that is). Returns those that changed. Wakes nobody.
    pub fn archive_cards(
        &self,
        group_id: i64,
        by: &str,
        ids: &[i64],
        before: Option<&str>,
        back: bool,
    ) -> Result<Vec<i64>> {
        self.require_planner(group_id, by)?;
        let day = |s: &str| chrono::NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok();
        let mut ids = ids.to_vec();
        if let Some(text) = before {
            let (day, card) = (day(text), crate::tasks::card_id(text).ok());
            if day.is_none() && card.is_none() {
                bail!("{text:?} is neither a card nor a day (e.g. #card-12 or 2027-01-02)");
            }
            let cards = self.db().cards_light(group_id)?;
            let open = |id: i64| cards.iter().any(|c| c.id == id && c.status != CardStatus::Done);
            let closed = |c: &Card| chrono::DateTime::parse_from_rfc3339(&c.updated_at).ok().map(|t| t.date_naive());
            let earlier = |c: &Card| match day {
                Some(day) => closed(c).is_some_and(|d| d < day),
                None => card.is_some_and(|id| c.id < id),
            };
            let of = |c: &&Card| c.status == CardStatus::Done && !c.parent.is_some_and(open) && earlier(c);
            ids.extend(cards.iter().filter(of).map(|c| c.id));
        }
        self.change_cards(group_id, by, |db| db.archive_cards(group_id, &ids, back))
    }

    /// Moves cards to another chat of the project and tells the app what changed in both.
    pub(crate) fn move_cards(&self, from: i64, cards: &[i64], to: i64) -> Result<()> {
        if cards.is_empty() {
            return Ok(());
        }
        let changed = {
            let db = self.db();
            let before = [db.cards(from)?, db.cards(to)?];
            db.move_cards(from, cards, to)?;
            [changed_cards(&before[0], &db.cards(from)?), changed_cards(&before[1], &db.cards(to)?)].concat()
        };
        self.emit_cards(changed);
        Ok(())
    }

    pub(crate) fn emit_cards(&self, cards: Vec<Card>) {
        for card in cards {
            self.emit(Event::Card { group_id: card.group_id, card });
        }
    }
}

/// The cards of a chat that are new or different since `before`: one change reaches others too (a
/// parent follows its subtasks, a card waits on another).
pub(crate) fn changed_cards(before: &[Card], after: &[Card]) -> Vec<Card> {
    let old = |id: i64| before.iter().find(|c| c.id == id);
    let same = |c: &Card| old(c.id).is_some_and(|o| serde_json::to_value(o).ok() == serde_json::to_value(c).ok());
    after.iter().filter(|c| !same(c)).cloned().collect()
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::app::Config;
    use crate::app::tests::{running, team_app};
    use crate::model::{Group, Member};
    use crate::store::MemberConfig;

    /// #card-820: only the lead or the boss closes a card; a card given to someone wakes them.
    #[test]
    fn only_the_lead_closes_a_card_and_a_new_assignee_is_told() {
        let home = std::env::temp_dir().join(format!("quattro-card-guard-{}", std::process::id()));
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai, mira) = {
            let db = app.db();
            let g = db.create_group("demo", ".").unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &agy).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            let mira = db.create_member(g.id, "mira", false, &agy).unwrap();
            (g, kai, mira)
        };
        let card = |title: &str, after: &[i64]| app.create_card(g.id, "lead", title, "", None, None, after).unwrap();
        let status = |s: &str| CardPatch { status: Some(s.to_owned().into()), ..Default::default() };
        let assign = |to: &str| CardPatch { assignee: Some(to.into()), ..Default::default() };
        let told = |m: &Member| {
            app.db()
                .pending(m.id)
                .unwrap()
                .iter()
                .filter(|x| x.meta.as_ref().is_some_and(|v| v["code"] == "card_assigned"))
                .count()
        };

        // done: of a card that is not theirs a member is refused; the lead and the boss may
        let a = card("a", &[]);
        app.update_card(g.id, "kai", a.id, status("doing")).unwrap();
        let refused = app.update_card(g.id, "kai", a.id, status("done")).unwrap_err();
        assert!(format!("{refused:#}").contains("is not yours"), "{refused:#}");
        assert_eq!(app.db().card(g.id, a.id).unwrap().status, CardStatus::Doing);
        app.update_card(g.id, "lead", a.id, status("done")).unwrap();
        let b = card("b", &[]);
        app.update_card(g.id, BOSS, b.id, status("done")).unwrap();
        // a parent still follows its subtasks
        let parent = card("parent", &[]);
        let child = app.create_card(g.id, "lead", "child", "", None, Some(parent.id), &[]).unwrap();
        app.update_card(g.id, "lead", child.id, status("done")).unwrap();
        assert_eq!(app.db().card(g.id, parent.id).unwrap().status, CardStatus::Done);

        // reassigned: the new assignee is woken, once
        let c = card("c", &[]);
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        assert_eq!(told(&kai), 1);
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        assert_eq!(told(&kai), 1, "the same assignee again");
        app.update_card(g.id, "lead", c.id, assign("")).unwrap();
        assert_eq!(told(&kai), 1, "unassigned");
        // handed back: only when the owner itself gives it to the lead
        let mut events = app.events.subscribe();
        let mut handed = || {
            let mut out = vec![];
            while let Ok(e) = events.try_recv() {
                if let Event::HandedBack { card, member, .. } = e {
                    out.push((card, member));
                }
            }
            out
        };
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        app.update_card(g.id, "mira", c.id, assign("lead")).unwrap();
        assert_eq!(handed(), [], "given by somebody else");
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        app.update_card(g.id, "kai", c.id, assign("mira")).unwrap();
        assert_eq!(handed(), [], "passed on to another member");
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        app.update_card(g.id, "kai", c.id, assign("lead")).unwrap();
        app.update_card(g.id, "kai", c.id, assign("lead")).unwrap();
        assert_eq!(handed(), [(c.id, "kai".to_string())], "once");
        app.update_card(g.id, "lead", c.id, assign("")).unwrap();
        let (told_kai, told_mira) = (told(&kai), told(&mira));
        // taken by oneself: nobody to wake
        app.update_card(g.id, "mira", c.id, assign("mira")).unwrap();
        assert_eq!(told(&mira), told_mira);
        // still waiting on another card: told at once, with what is not finished, and when it is free
        let first = card("first", &[]);
        let later = card("later", &[first.id]);
        app.update_card(g.id, "lead", later.id, assign("kai")).unwrap();
        assert_eq!(told(&kai), told_kai + 1);
        let last = app.db().pending(kai.id).unwrap().pop().unwrap();
        let read = crate::work::prompts::format_message(&last, true);
        assert!(read.contains(&format!("not finished yet: #card-{} [todo] first (unassigned)", first.id)), "{read}");
        app.update_card(g.id, "lead", first.id, status("done")).unwrap();
        let ready = app.db().pending(kai.id).unwrap();
        assert!(ready.iter().any(|x| x.meta.as_ref().is_some_and(|v| v["code"] == "card_ready")), "{ready:?}");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_reopened_card_wakes_its_assignee() {
        let home = std::env::temp_dir().join(format!("quattro-card-reopen-{}", std::process::id()));
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai, mira) = {
            let db = app.db();
            let g = db.create_group("demo", ".").unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &agy).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            let mira = db.create_member(g.id, "mira", false, &agy).unwrap();
            (g, kai, mira)
        };
        let c = app.create_card(g.id, "lead", "links", "", Some("kai"), None, &[]).unwrap();
        let change = |by: &str, status: &str, to: Option<&str>| {
            let patch = CardPatch {
                status: Some(status.to_owned().into()),
                assignee: to.map(Into::into),
                ..Default::default()
            };
            app.update_card(g.id, by, c.id, patch).unwrap();
        };
        let told = |m: &Member, code: &str| {
            let pending = app.db().pending(m.id).unwrap();
            pending.into_iter().filter(|x| x.meta.as_ref().is_some_and(|v| v["code"] == code)).collect::<Vec<_>>()
        };

        change("lead", "doing", None);
        change("lead", "done", None);
        assert!(told(&kai, "card_reopened").is_empty(), "begun and closed: not reopened");
        change(BOSS, "doing", None);
        let woken = told(&kai, "card_reopened");
        assert_eq!(woken.len(), 1);
        assert!(woken[0].text.contains(&format!("boss reopened #card-{} (links)", c.id)), "{}", woken[0].text);
        change("lead", "todo", None);
        assert_eq!(told(&kai, "card_reopened").len(), 1, "it was open already");
        // by its assignee: they know
        change("lead", "done", None);
        change("kai", "doing", None);
        assert_eq!(told(&kai, "card_reopened").len(), 1);
        // reopened for someone else: that one is given it, once
        change("lead", "done", None);
        change("lead", "todo", Some("mira"));
        assert_eq!((told(&mira, "card_assigned").len(), told(&mira, "card_reopened").len()), (1, 0));
        assert_eq!(told(&kai, "card_reopened").len(), 1);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The system notices routed to a member (what wakes it), by code.
    fn woken_by(app: &App, g: &Group, name: &str) -> Vec<String> {
        let m = app.member(g.id, name).unwrap();
        let pending = app.db().pending(m.id).unwrap();
        pending.iter().filter_map(|x| x.meta.as_ref()?.get("code")?.as_str().map(String::from)).collect()
    }

    fn set_status(app: &App, g: &Group, id: i64, status: &str) {
        app.update_card(g.id, BOSS, id, CardPatch { status: Some(status.to_owned().into()), ..Default::default() })
            .unwrap();
    }

    #[test]
    fn the_last_dependency_done_wakes_the_next_owner_once() {
        let (app, g, home) = team_app("deps");
        let a1 = app.create_card(g.id, "lead", "a1", "", None, None, &[]).unwrap();
        let a2 = app.create_card(g.id, "lead", "a2", "", None, None, &[]).unwrap();
        let b = app.create_card(g.id, "lead", "b", "", Some("kai"), None, &[a1.id, a2.id]).unwrap();
        let c = app.create_card(g.id, "lead", "c", "", None, None, &[a2.id]).unwrap();
        let mut events = app.subscribe();

        set_status(&app, &g, a1.id, "done");
        assert_eq!(woken_by(&app, &g, "kai"), ["card_assigned"], "b still waits on a2");
        set_status(&app, &g, a2.id, "done");
        assert_eq!(woken_by(&app, &g, "kai"), ["card_assigned", "card_ready"]);
        // c has no assignee: the lead is told
        assert_eq!(woken_by(&app, &g, "lead"), ["card_ready"]);
        // the waiting cards were sent to the app as they changed
        let mut sent = vec![];
        while let Ok(e) = events.try_recv() {
            if let Event::Card { card, .. } = e {
                sent.push(card.id);
            }
        }
        assert!(sent.contains(&b.id) && sent.contains(&c.id));
        // nothing more for later changes that free nothing
        set_status(&app, &g, a2.id, "done");
        app.update_card(g.id, BOSS, b.id, CardPatch { title: Some("b2".into()), ..Default::default() }).unwrap();
        set_status(&app, &g, b.id, "doing");
        set_status(&app, &g, b.id, "done");
        assert_eq!(woken_by(&app, &g, "kai").len(), 2);
        let _ = std::fs::remove_dir_all(home);
    }

    /// Who began before the last was done is woken by it only when nothing else would go on.
    #[test]
    fn who_has_begun_hears_it_as_news() {
        let (app, g, home) = team_app("begun");
        let kai = app.member(g.id, "kai").unwrap();
        let begun = |title: &str| {
            let first = app.create_card(g.id, "lead", "first", "", None, None, &[]).unwrap();
            let next = app.create_card(g.id, "lead", title, "", Some("kai"), None, &[first.id]).unwrap();
            set_status(&app, &g, next.id, "doing");
            (first.id, next.id)
        };
        let (first, _) = begun("resting");
        set_status(&app, &g, first, "done");
        assert_eq!(woken_by(&app, &g, "kai"), ["card_assigned", "card_free"], "nobody else would go on");

        let (first, next) = begun("handed in");
        let open = crate::model::CardOpen {
            kind: crate::model::SaidKind::Finished,
            by: "kai".into(),
            message: 1,
            text: String::new(),
            at: crate::model::now(),
            group_id: None,
        };
        app.db().set_card_open(g.id, next, Some(&open)).unwrap();
        let before = app.db().pending(kai.id).unwrap().len();
        set_status(&app, &g, first, "done");
        assert_eq!(app.db().pending(kai.id).unwrap().len(), before);
        let last = app.db().messages(g.id, 0, None, 1).unwrap().pop().unwrap();
        assert_eq!(last.meta.unwrap()["code"], "card_free", "said in the chat");
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn a_parent_done_tells_the_lead_and_frees_what_waits_on_it() {
        let (app, g, home) = team_app("parent");
        let p = app.create_card(g.id, "lead", "goal", "", None, None, &[]).unwrap();
        let k1 = app.create_card(g.id, "lead", "k1", "", Some("kai"), Some(p.id), &[]).unwrap();
        let k2 = app.create_card(g.id, "lead", "k2", "", Some("kai"), Some(p.id), &[k1.id]).unwrap();
        let next = app.create_card(g.id, "lead", "next", "", Some("kai"), None, &[p.id]).unwrap();
        set_status(&app, &g, k1.id, "done");
        assert_eq!(
            woken_by(&app, &g, "kai"),
            ["card_assigned", "card_assigned", "card_assigned", "card_ready"],
            "k2 can start"
        );
        assert!(woken_by(&app, &g, "lead").is_empty());
        set_status(&app, &g, k2.id, "done");
        assert_eq!(app.db().card(g.id, p.id).unwrap().status, CardStatus::Done);
        assert_eq!(woken_by(&app, &g, "lead"), ["card_children_done"]);
        assert_eq!(woken_by(&app, &g, "kai")[3..], ["card_ready", "card_ready"], "then `next`");
        assert!(app.db().card(g.id, next.id).unwrap().waiting_on.is_empty());
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn ready_assignments_post_the_allocated_id_and_only_wake_the_owner() {
        let (app, g, home) = team_app("assign");
        let kai = app.member(g.id, "kai").unwrap();
        app.db().set_status(kai.id, "stopped", "").unwrap();
        let prerequisite = app.create_card(g.id, "lead", "prep", "", None, None, &[]).unwrap();
        set_status(&app, &g, prerequisite.id, "done");
        let card =
            app.create_card(g.id, "lead", "review @lead @all", "", Some("kai"), None, &[prerequisite.id]).unwrap();
        let pending = app.db().pending(kai.id).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].text, format!("@kai #card-{} review @lead @all", card.id));
        assert_eq!(pending[0].mentions, ["kai"]);
        assert_eq!(app.member(g.id, "kai").unwrap().status, "idle");
        assert!(woken_by(&app, &g, "lead").is_empty());
        let own = app.create_card(g.id, "kai", "my follow-up", "", Some("kai"), None, &[]).unwrap();
        assert_eq!(app.db().pending(kai.id).unwrap().len(), 1);
        let last = app.db().max_message_id(g.id).unwrap();
        assert_eq!(app.db().message(g.id, last).unwrap().text, format!("@kai #card-{} my follow-up", own.id));
        assert!(app.create_card(g.id, "lead", "invalid", "", Some("nobody"), None, &[]).is_err());
        assert_eq!(app.db().max_message_id(g.id).unwrap(), last);
        let _ = std::fs::remove_dir_all(home);
    }

    /// A card started while its assignee works is that turn's card; a card counts the tokens of its
    /// turns, and a parent its subtasks' too.
    #[test]
    fn a_card_counts_the_turns_that_worked_on_it() {
        let (app, g, home) = team_app("card-usage");
        let kai = app.member(g.id, "kai").unwrap();
        let parent = app.create_card(g.id, "lead", "feature", "", Some("lead"), None, &[]).unwrap();
        let card = app.create_card(g.id, "lead", "part", "", Some("kai"), Some(parent.id), &[]).unwrap();
        let run = running(&app, &kai);
        set_status(&app, &g, card.id, "doing");
        assert_eq!(app.db().run(run).unwrap().card_id, Some(card.id));
        let used = crate::model::Usage { input: 10, cache_read: 100, cache_write: 5, output: 20 };
        app.db().set_run_usage(run, Some(&used), None).unwrap();
        let other = app.db().create_run(&kai, "").unwrap();
        app.db().set_run_card(other.id, Some(card.id)).unwrap();
        let cards = app.db().cards(g.id).unwrap();
        let usage = |id: i64| cards.iter().find(|c| c.id == id).unwrap().usage;
        assert_eq!(usage(card.id), Some(crate::model::CardUsage { tokens: used, runs: 2 }));
        assert_eq!(usage(parent.id), usage(card.id), "the parent adds its subtasks'");
        let none = app.create_card(g.id, "lead", "untouched", "", None, None, &[]).unwrap();
        assert_eq!(app.db().card(g.id, none.id).unwrap().usage, None);
        let _ = std::fs::remove_dir_all(home);
    }
}
