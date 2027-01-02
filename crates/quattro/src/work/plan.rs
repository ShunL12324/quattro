//! `quattro plan`: the way to a thread's goal as linked steps in one text. The steps are the thread's
//! cards; the text is only how its owner writes and changes them (store/plan.rs applies it).

use std::fmt;
use std::sync::Arc;

use anyhow::{Result, bail};

use crate::app::App;
use crate::coded::Notice;
use crate::model::{BOSS, Card, Group};
use crate::store::kept_links;
use crate::tasks::CardStatus;

pub const HELP: &str = "\
One line for each step, what is to be done indented below it:

  files @kai: The daemon says which threads share files
    Outcome: People see which threads change the same files.
    - [ ] The daemon finds them
    - [ ] The list names them
    Goal, files, anything else
  space @theo after files: The space on live data
  look @iris after space, early: Look check
  test after look: Full test in the real app

  Outcome:     one plain sentence for people: what they have when it is done
  - [ ]        a checkpoint, something one can see is true; 2 to 6 of them when the step takes a while.
               Its member ticks them (`quattro tick`); sent again in the same words it stays ticked
  name         only links the lines of this text; the step then has a task number
  @who         who does it. Without: nobody yet, and you are woken when it can start
  after a, b   it cannot be finished before these are: names of this text, or numbers (#12)
  early        wakes its member now, although it still waits. The others are woken once theirs can start

A step that exists goes by its number. `quattro plan` prints them all like this; send back only the
lines you change, each as it should be from then on (without `after` it waits for nothing). A line left
out changes nothing, and neither does a missing text below a line, or the state in [brackets]:

  #1257 @theo after #1250 [todo]: The space on live data
  drop #1258: the first check showed it is not needed

Dropped is not finished: the step leaves the count, and what waited for it waits for what it waited for.
All lines are applied, or, when one is wrong, none.

Smaller steps pay: a member whose memory is full loses most of it in the middle of the work (measured
for Claude: from about 153k to 16k tokens) and reads again; about 20% of its reading was that.";

/// How a line, or a link, names a step.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Key {
    New(String),
    Card(i64),
}

impl Key {
    fn read(word: &str) -> Self {
        crate::tasks::card_id(word).map_or_else(|_| Self::New(word.into()), Self::Card)
    }

    /// The card's number; a new step has none.
    pub fn id(&self) -> i64 {
        match self {
            Self::Card(id) => *id,
            Self::New(_) => 0,
        }
    }
}

impl fmt::Display for Key {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::New(name) => f.write_str(name),
            Self::Card(id) => write!(f, "#{id}"),
        }
    }
}

#[derive(Debug)]
pub struct Line {
    /// Its number in the text.
    pub no: usize,
    pub what: What,
}

#[derive(Debug)]
pub enum What {
    Step(Step),
    Drop { card: i64, reason: String },
}

#[derive(Debug)]
pub struct Step {
    pub key: Key,
    pub who: Option<String>,
    pub after: Vec<Key>,
    pub early: bool,
    pub title: String,
    pub body: String,
}

impl Line {
    pub fn key(&self) -> Key {
        match &self.what {
            What::Step(s) => s.key.clone(),
            What::Drop { card, .. } => Key::Card(*card),
        }
    }
}

/// Fails with everything that is wrong, in the order of the lines; nothing wrong is fine.
pub fn refuse(mut wrong: Vec<(usize, String)>) -> Result<()> {
    if wrong.is_empty() {
        return Ok(());
    }
    wrong.sort_by_key(|(no, _)| *no);
    let lines: Vec<String> = wrong.iter().map(|(no, why)| format!("line {no}: {why}")).collect();
    bail!("nothing was changed\n{}", lines.join("\n"))
}

pub fn parse(text: &str) -> Result<Vec<Line>> {
    let indent = |l: &str| l.len() - l.trim_start().len();
    let blank = |l: &&str| l.trim().is_empty();
    // (a text indented as a whole, as in a script, means the same)
    let margin = text.lines().filter(|l| !blank(l)).map(indent).min().unwrap_or(0);
    let mut blocks: Vec<(usize, &str, Vec<&str>)> = vec![];
    let mut wrong = vec![];
    for (i, l) in text.lines().enumerate() {
        let l = l.get(margin..).unwrap_or("").trim_end();
        match blocks.last_mut() {
            _ if !l.is_empty() && indent(l) == 0 => blocks.push((i + 1, l, vec![])),
            Some((_, _, below)) => below.push(l),
            None if l.is_empty() => {}
            None => wrong.push((i + 1, "it is indented, but there is no step above it".into())),
        }
    }
    let mut lines = vec![];
    for (no, head, below) in blocks {
        let margin = below.iter().filter(|l| !blank(l)).map(|l| indent(l)).min().unwrap_or(0);
        let below: Vec<&str> = below.iter().map(|l| l.get(margin..).unwrap_or("")).collect();
        match read_line(head, below.join("\n").trim()) {
            Ok(what) => lines.push(Line { no, what }),
            Err(why) => wrong.push((no, why)),
        }
    }
    refuse(wrong)?;
    if lines.is_empty() {
        bail!("there is no step in this text (`quattro plan --help` shows the format)");
    }
    Ok(lines)
}

fn read_line(head: &str, below: &str) -> Result<What, String> {
    let Some((head, title)) = head.split_once(':') else {
        return Err("it has no colon; a step is `name @who after other: what it is`, its text indented below".into());
    };
    let title = title.trim().to_string();
    // the state `quattro plan` prints
    let state = head.split_once('[').and_then(|(before, rest)| Some((before, rest.rsplit_once(']')?.1)));
    let head = state.map_or_else(|| head.to_string(), |(before, after)| format!("{before} {after}"));
    let mut words = head.split([' ', '\t', ',']).filter(|w| !w.is_empty());
    let first = words.next().ok_or("it has no name before the colon")?;
    if first == "drop" {
        let card = words.next().map(Key::read);
        return match (card, words.next()) {
            (Some(Key::Card(card)), None) => {
                let reason = [title.as_str(), below].join(" ").trim().to_string();
                if reason.is_empty() {
                    return Err(format!("say why: `drop #{card}: the reason`"));
                }
                Ok(What::Drop { card, reason })
            }
            _ => Err("one task is dropped by its number: `drop #12: the reason`".into()),
        };
    }
    if ["after", "early"].contains(&first) || first.starts_with('@') {
        return Err(format!("it begins with {first:?}: the step's name goes first"));
    }
    if title.is_empty() {
        return Err("it does not say what the step is, after the colon".into());
    }
    let mut step =
        Step { key: Key::read(first), who: None, after: vec![], early: false, title, body: below.to_string() };
    let mut links = false;
    for w in words {
        match w {
            "after" if !links => links = true,
            "early" => step.early = true,
            _ if w.starts_with('@') => {
                if step.who.replace(w.replacen('@', "", 1)).is_some() {
                    return Err("a step has one member (make it two steps)".into());
                }
            }
            _ if links => step.after.push(Key::read(w)),
            _ => return Err(format!("{w:?} is not understood; before the colon go @who, after …, early")),
        }
    }
    if links && step.after.is_empty() {
        return Err("it does not say what comes before it, behind `after`".into());
    }
    if step.early && step.who.is_none() {
        return Err("`early` wakes its member, but it has none".into());
    }
    Ok(What::Step(step))
}

/// The steps as they are, each a line that can be sent back. (`all`: also those closed, which
/// Headquarters has by the hundred.)
pub fn show(cards: &[Card], all: bool) -> String {
    let steps =
        cards.iter().filter(|c| c.parent.is_none() && c.archived.is_none() && (all || c.status != CardStatus::Done));
    let text: String = steps.map(|c| line_of(c, cards) + "\n").collect();
    if text.is_empty() {
        "There are no steps yet. `quattro plan --help` shows how to write them.\n".into()
    } else {
        text
    }
}

fn line_of(c: &Card, cards: &[Card]) -> String {
    if let Some(reason) = &c.dropped {
        return format!("drop #{}: {}", c.id, reason.split_whitespace().collect::<Vec<_>>().join(" "));
    }
    let who = c.assignee.as_ref().map(|a| format!(" @{a}")).unwrap_or_default();
    let after = numbers(&kept_links(c, cards));
    let after = if after.is_empty() { after } else { format!(" after {after}") };
    let mut state = vec![c.status.to_string()];
    state.extend(c.flags.iter().cloned());
    state.extend(c.open.as_ref().map(|o| crate::work::prompts::open_as(o.kind).to_string()));
    if !c.children.is_empty() {
        let (done, of) = crate::work::prompts::subtasks(c, cards);
        state.push(format!("subtasks {done}/{of} done"));
    }
    format!("#{}{who}{after} [{}]: {}", c.id, state.join(", "), c.title)
}

fn numbers(ids: &[i64]) -> String {
    ids.iter().map(|a| format!("#{a}")).collect::<Vec<_>>().join(", ")
}

impl App {
    /// Who plans the work here: the thread's owner (in Headquarters the lead), and the boss.
    pub(crate) fn require_planner(&self, group: i64, by: &str) -> Result<()> {
        let lead = self.db().lead(group)?.name;
        if by != BOSS && by != lead {
            bail!("@{lead} plans the work here: tell them what you would change (`quattro question`)");
        }
        Ok(())
    }
}

/// Applies a text and wakes those who can start now, and those marked `early`. Returns what became
/// of each line.
pub fn write(app: &Arc<App>, group: &Group, by: &str, text: &str) -> Result<String> {
    app.require_planner(group.id, by)?;
    app.db().check_open(group.id)?;
    let lines = parse(text)?;
    let (before, applied, after) = app.change_cards(group.id, by, |db| {
        let before = db.cards(group.id)?;
        let applied = db.apply_plan(group.id, by, &lines)?;
        Ok((before, applied, db.cards(group.id)?))
    })?;
    let old = |id: i64| before.iter().find(|c| c.id == id);
    let now = |id: i64| after.iter().find(|c| c.id == id);
    let dropped: Vec<i64> = after
        .iter()
        .filter(|c| c.dropped.is_some() && old(c.id).is_some_and(|o| o.status != CardStatus::Done))
        .map(|c| c.id)
        .collect();

    let mut woken = vec![];
    let mut freed = vec![];
    for c in after.iter().filter(|c| c.status != CardStatus::Done && c.children.is_empty()) {
        let free = c.waiting_on.is_empty() && old(c.id).is_some_and(|o| !o.waiting_on.is_empty());
        if free {
            freed.push(c.id);
        }
        let Some(who) = c.assignee.as_deref().filter(|w| *w != by) else { continue };
        // (freed by a card dropped: App::change_cards has said so)
        if free && c.after.iter().any(|a| dropped.contains(a)) {
            woken.push(c.id);
            continue;
        }
        let given = old(c.id).is_none_or(|o| o.assignee != c.assignee);
        let can_start = c.waiting_on.is_empty() && (given || (free && c.status == CardStatus::Todo));
        if can_start || applied.early.contains(&c.id) {
            let unfinished = crate::work::prompts::not_finished(c, &after);
            // (woken while it still waits: only by `early`)
            app.notify(group.id, Notice::card_begin_now(c.id, &c.title, who, &c.waiting_on, unfinished), &[who]);
            woken.push(c.id);
        }
    }

    let stands = |c: &Card| {
        let who = c.assignee.as_deref();
        match who.filter(|_| woken.contains(&c.id)) {
            Some(who) => format!("@{who} is told"),
            None if !c.waiting_on.is_empty() => format!("waits for {}", numbers(&c.waiting_on)),
            None if c.status != CardStatus::Todo => c.status.to_string(),
            None => format!("can start now{}", if who.is_none() { ", nobody has it yet" } else { "" }),
        }
    };
    let mut said = String::new();
    for (line, (id, changed)) in lines.iter().zip(&applied.lines) {
        let Some(c) = now(*id) else { continue };
        let became = match &line.what {
            What::Drop { .. } if *changed => format!("#{id} is dropped"),
            What::Step(Step { key: Key::New(name), .. }) => format!("{name} is #{id}: {}", stands(c)),
            What::Step(_) if *changed || woken.contains(id) => format!("#{id} is changed: {}", stands(c)),
            _ => format!("#{id} was like this already"),
        };
        said.push_str(&format!("{became}\n"));
    }
    // what else a dropped step changed
    let written = |id: &i64| applied.lines.iter().any(|(l, _)| l == id);
    for c in freed.iter().filter(|id| !written(id)).filter_map(|id| now(*id)) {
        said.push_str(&format!("#{} waits for nothing now: {}\n", c.id, stands(c)));
    }
    if !dropped.is_empty() {
        crate::checks::facts::closed_later(app, group, by, dropped);
    }
    Ok(said)
}
#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::app::Config;
    use crate::store::{CardPatch, MemberConfig, Store};
    use crate::work::To;

    /// A thread kai answers for, with mira and june.
    struct Demo {
        app: Arc<App>,
        home: PathBuf,
        g: Group,
    }

    impl Drop for Demo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.home);
        }
    }

    fn demo(tag: &str) -> Demo {
        let home = std::env::temp_dir().join(format!("quattro-plan-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let main = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            for (name, lead) in [("lead", true), ("kai", false), ("mira", false), ("june", false)] {
                db.create_member(g.id, name, lead, &claude).unwrap();
            }
            g.id
        };
        let to = To { title: "Map".into(), goal: "A map".into(), owner: Some("kai".into()), ..Default::default() };
        let g = app.open_thread(main, "lead", &to).unwrap();
        let d = Demo { app, home, g };
        d.woken();
        d
    }

    impl Demo {
        fn plan(&self, text: &str) -> Result<String> {
            write(&self.app, &self.g, "kai", text)
        }

        fn refused(&self, text: &str) -> String {
            let before = serde_json::to_value(self.cards()).unwrap();
            let why = format!("{:#}", self.plan(text).unwrap_err());
            assert_eq!(serde_json::to_value(self.cards()).unwrap(), before, "nothing is changed: {why}");
            assert!(self.woken().is_empty(), "nobody is woken: {why}");
            why
        }

        fn cards(&self) -> Vec<Card> {
            self.app.db().cards(self.g.id).unwrap()
        }

        fn card(&self, title: &str) -> Card {
            self.cards().into_iter().find(|c| c.title == title).unwrap()
        }

        fn shown(&self) -> String {
            show(&self.cards(), true)
        }

        fn status(&self, title: &str, status: &str) {
            let p = CardPatch { status: Some(status.to_owned().into()), ..Default::default() };
            self.app.update_card(self.g.id, "kai", self.card(title).id, p).unwrap();
        }

        /// Who was woken since the last look, and by which notice.
        fn woken(&self) -> Vec<(String, String)> {
            let mut out = vec![];
            for name in ["kai", "mira", "june"] {
                let id = self.app.member(self.g.id, name).unwrap().id;
                let db = self.app.db();
                let pending = db.pending(id).unwrap();
                for m in &pending {
                    let code = m.meta.as_ref().and_then(|v| v["code"].as_str()).unwrap_or_default();
                    out.push((name.to_string(), code.to_string()));
                }
            }
            self.app.db().sql("UPDATE inbox SET acked = 1");
            out
        }
    }

    fn who(woken: &[(String, String)]) -> Vec<&str> {
        woken.iter().map(|(n, _)| n.as_str()).collect()
    }

    const CHAIN: &str = "a @mira: A\n  Goal: x\n\n  - y\nb @june after a: B\nc after b: C\n";

    #[test]
    fn a_text_is_read_line_by_line() {
        let lines =
            parse("\n  x @mira after y, #12, early: Do: it\n    one\n      two\n\n  drop 7: no\n    need\n").unwrap();
        assert_eq!((lines[0].no, lines[1].no), (2, 6));
        let What::Step(s) = &lines[0].what else { panic!() };
        assert_eq!((s.title.as_str(), s.body.as_str()), ("Do: it", "one\n  two"));
        assert_eq!(s.after, [Key::New("y".into()), Key::Card(12)]);
        assert!(s.early && s.who.as_deref() == Some("mira"));
        assert!(matches!(&lines[1].what, What::Drop { card: 7, reason } if reason == "no need"));

        let why = parse("a @mira @june: A\nb\nc after: C\ndrop #3:\nd quickly: D\ne early: E").unwrap_err().to_string();
        for no in 1..=6 {
            assert!(why.contains(&format!("line {no}: ")), "{why}");
        }
        assert!(parse(" \n").is_err());
        assert!(HELP.contains("after") && parse(HELP.split("\n\n").nth(1).unwrap()).unwrap().len() == 4);
        assert!(crate::tasks::checkpoints::outcome(HELP.split("\n\n").nth(1).unwrap()).is_some());
    }

    #[test]
    fn a_plan_wakes_only_who_can_start() {
        let d = demo("free");
        d.plan(CHAIN).unwrap();
        assert_eq!(d.card("A").body, "Goal: x\n\n- y");
        assert_eq!(d.card("C").after, [d.card("B").id]);
        assert_eq!(who(&d.woken()), ["mira"]);
        d.status("A", "done");
        assert_eq!(who(&d.woken()), ["june"]);
        d.status("B", "done");
        assert!(who(&d.woken()).contains(&"kai"), "nobody has the step: its owner hears it");
        // `early` wakes one that waits, and is not kept
        let said = d.plan("x @mira: X\ny @june after x, early: Y").unwrap();
        assert_eq!(who(&d.woken()), ["mira", "june"], "{said}");
        assert!(!d.shown().contains("early"));
        let june = d.app.member(d.g.id, "june").unwrap().id;
        d.app.db().sql("UPDATE inbox SET acked = 0");
        let told = d.app.db().pending(june).unwrap().pop().unwrap().meta.unwrap();
        let begin = told["params"]["facts"][0].as_str().unwrap();
        assert!(begin.starts_with("begin now") && begin.ends_with(&format!("#card-{} is", d.card("X").id)), "{begin}");
        assert!(!told.to_string().contains("your call"));
    }

    #[test]
    fn a_wrong_line_refuses_the_whole_text() {
        let d = demo("refused");
        d.plan(CHAIN).unwrap();
        d.woken();
        let (a, b, c) = (d.card("A").id, d.card("B").id, d.card("C").id);
        let why = d.refused("n @mira: N\nm @nobody: M\no after nothing: O\n#999: P\nq after #998: Q\nn: again");
        for no in 2..=6 {
            assert!(why.contains(&format!("line {no}: ")), "{why}");
        }
        assert!(!why.contains("line 1: "), "{why}");
        let circle = d.refused("n: N\nx after y: X\ny after x: Y");
        assert!(circle.contains("line 3: ") && circle.contains("circle"), "{circle}");
        let circle = d.refused(&format!("n after #{c}: N\n#{a} @mira after n: A"));
        assert!(circle.contains("line 2: "), "through the tasks there are: {circle}");
        assert!(d.refused("x after x: X").contains("itself"));
        // links may turn around in one text
        d.plan(&format!("#{a} @mira after #{b}: A\n#{b} @june: B")).unwrap();
        assert_eq!((d.card("A").after, d.card("B").after), (vec![b], vec![]));
        // a thread's owner plans it
        assert!(write(&d.app, &d.g, "mira", "z: Z").is_err());
        assert!(write(&d.app, &d.g, BOSS, "z: Z").is_ok());
    }

    #[test]
    fn a_line_changes_its_step_and_the_others_stay() {
        let d = demo("change");
        d.plan(CHAIN).unwrap();
        d.woken();
        let shown = d.shown();
        let before = serde_json::to_value(d.cards()).unwrap();
        let said = d.plan(&shown).unwrap();
        assert_eq!(serde_json::to_value(d.cards()).unwrap(), before, "sent back as printed: {said}");
        assert!(d.woken().is_empty());

        let (a, b) = (d.card("A").id, d.card("B").id);
        d.plan(&format!("#{b} @mira: B2\nn @june after #{a}: N")).unwrap();
        let b2 = d.card("B2");
        assert_eq!((b2.id, b2.after.len(), b2.assignee.as_deref()), (b, 0, Some("mira")));
        assert_eq!(who(&d.woken()), ["mira"], "it is hers now and waits for nothing");
        assert_eq!(d.card("N").after, [a]);
        assert_eq!((d.card("A").body.as_str(), d.card("C").after), ("Goal: x\n\n- y", vec![b]));
        d.plan(&format!("#{a} @mira: A\n  new text")).unwrap();
        assert_eq!(d.card("A").body, "new text");
        assert!(d.woken().is_empty());

        // what its member ticked stays when the step is sent again
        let step = format!("#{a} @mira: A\n  Outcome: It is so.\n  - [ ] one\n  - [ ] two");
        d.plan(&step).unwrap();
        d.app
            .tick(d.g.id, "mira", Some(a), &crate::tasks::checkpoints::Tick { points: vec![1], ..Default::default() })
            .unwrap();
        let ticked = serde_json::to_value(d.card("A")).unwrap();
        d.plan(&step).unwrap();
        assert_eq!(serde_json::to_value(d.card("A")).unwrap(), ticked);
        d.plan(&format!("{step}, really")).unwrap();
        let points: Vec<_> = d.card("A").checkpoints.into_iter().map(|p| (p.text, p.done)).collect();
        assert_eq!(points, [("one".into(), true), ("two, really".to_string(), false)]);
    }

    #[test]
    fn a_dropped_step_hands_its_waits_on() {
        let d = demo("drop");
        d.plan("a @mira: A\nb @mira after a: B\nc @june after b: C").unwrap();
        d.woken();
        let (a, b, c) = (d.card("A").id, d.card("B").id, d.card("C").id);
        assert!(d.refused(&format!("drop #{b}:")).contains("line 1: "));
        d.plan(&format!("drop #{b}: not needed")).unwrap();
        let dropped = d.card("B");
        assert_eq!((dropped.status.as_str(), dropped.dropped.as_deref()), ("done", Some("not needed")));
        assert_eq!(d.card("C").waiting_on, [a], "it waits for what the dropped one waited for");
        assert!(d.woken().is_empty(), "nobody became free");
        let steps = d.app.db().work(&d.g).unwrap().unwrap().steps;
        assert_eq!((steps.done, steps.total), (0, 2), "left out of the count");
        assert!(d.shown().contains(&format!("#{c} @june after #{a} [")), "{}", d.shown());
        d.plan(&d.shown()).unwrap();
        assert_eq!(d.card("C").waiting_on, [a]);

        // the command for one card: whoever is free now is woken, once
        let drop = |by: &str, id: i64, why: &str| {
            let p = CardPatch { dropped: Some(why.into()), ..Default::default() };
            d.app.update_card(d.g.id, by, id, p)
        };
        assert!(drop("mira", a, "no").is_err(), "only the owner");
        assert!(drop("kai", a, " ").is_err(), "the reason is required");
        drop("kai", a, "done elsewhere").unwrap();
        assert_eq!(d.woken(), [("june".to_string(), "card_ready".to_string())]);

        // a dropped step does not hold up closing the thread; an open one does
        assert!(d.app.close_thread(d.g.id, "kai", "ok", false).is_err());
        d.status("C", "done");
        d.app.close_thread(d.g.id, "kai", "ok", false).unwrap();
    }

    /// #card-2117: closed cards are put away and taken back; nothing else of them changes.
    #[test]
    fn closed_cards_are_put_away_and_taken_back() {
        let d = demo("away");
        d.plan("a @mira: A\nb @mira after a: B\nc @june after b: C").unwrap();
        let (a, b, c) = (d.card("A").id, d.card("B").id, d.card("C").id);
        let kid = d.app.create_card(d.g.id, "kai", "kid", "", Some("mira"), Some(a), &[]).unwrap().id;
        let put = |by: &str, ids: &[i64], before: Option<&str>, back: bool| {
            d.app.archive_cards(d.g.id, by, ids, before, back)
        };
        let steps = || {
            let s = d.app.db().work(&d.g).unwrap().unwrap().steps;
            (s.done, s.total)
        };
        d.status("kid", "done");
        d.woken();
        assert!(put("mira", &[a], None, false).is_err(), "only the owner");
        assert!(put("kai", &[a, c], None, false).is_err(), "one is open: none is put away");
        assert!(put("kai", &[], Some("soon"), false).is_err());
        assert!(d.card("A").archived.is_none());
        assert_eq!(steps(), (1, 3));

        let before = d.card("A");
        assert_eq!(put("kai", &[a], None, false).unwrap(), [a, kid], "with its subtasks");
        assert!(d.woken().is_empty(), "wakes nobody");
        let away = d.card("A");
        assert!(away.archived.is_some());
        assert_eq!((away.updated_at, away.unblocks), (before.updated_at, vec![b]));
        assert!(d.card("B").waiting_on.is_empty());
        assert_eq!(steps(), (0, 2));
        assert!(!d.shown().contains(&format!("#{a} @")), "{}", d.shown());

        assert_eq!(put("kai", &[kid], None, true).unwrap(), [a, kid]);
        assert_eq!(steps(), (1, 3));
        // all before a card, or closed before a day
        d.status("B", "done");
        assert_eq!(put("kai", &[], Some(&format!("#card-{b}")), false).unwrap(), [a, kid]);
        assert_eq!(put("kai", &[], Some("2001-01-01"), false).unwrap(), [0i64; 0]);
        assert_eq!(put("kai", &[], Some("2999-01-01"), false).unwrap(), [b]);
        // taken up again it is back by itself
        d.status("B", "doing");
        assert!(d.card("B").archived.is_none());
    }

    #[test]
    fn a_drop_in_a_plan_wakes_the_freed_once() {
        let d = demo("freed");
        d.plan("a @mira: A\nc @june after a: C").unwrap();
        d.status("A", "doing");
        d.woken();
        let said = d.plan(&format!("drop #{}: no", d.card("A").id)).unwrap();
        let mira = ("mira".to_string(), "card_dropped".to_string());
        assert_eq!(d.woken(), [mira, ("june".to_string(), "card_ready".to_string())], "{said}");
        assert!(said.contains("@june is told"), "{said}");
    }

    #[test]
    fn a_dropped_step_can_be_taken_up_again() {
        let d = demo("again");
        d.plan(CHAIN).unwrap();
        let a = d.card("A").id;
        d.plan(&format!("drop #{a}: no")).unwrap();
        assert!(d.refused_after_quiet(&format!("#{a} @mira: A")).contains("card move"));
        d.status("A", "todo");
        let back = d.card("A");
        assert_eq!((back.status.as_str(), back.dropped), ("todo", None));
        assert_eq!(d.card("B").waiting_on, [a], "waited on as before");
        // the app begins it right away
        d.plan(&format!("drop #{a}: no")).unwrap();
        d.status("A", "doing");
        assert_eq!((d.card("A").status.as_str(), d.card("A").dropped), ("doing", None));
    }

    #[test]
    fn dropping_a_step_drops_its_open_subtasks() {
        let d = demo("subtasks");
        d.plan("a @mira: A\nb @june after a: B").unwrap();
        let a = d.card("A").id;
        for t in ["done one", "open one"] {
            d.app.create_card(d.g.id, "kai", t, "", Some("mira"), Some(a), &[]).unwrap();
        }
        d.status("done one", "done");
        d.woken();
        d.plan(&format!("drop #{a}: no")).unwrap();
        assert_eq!(d.card("A").dropped.as_deref(), Some("no"));
        assert_eq!(d.card("open one").dropped.as_deref(), Some("no"));
        assert_eq!(d.card("done one").dropped, None, "finished stays finished");
        assert!(d.card("B").waiting_on.is_empty());
        assert_eq!(who(&d.woken()), ["june"]);
    }

    impl Demo {
        fn refused_after_quiet(&self, text: &str) -> String {
            self.woken();
            self.refused(text)
        }
    }
}
