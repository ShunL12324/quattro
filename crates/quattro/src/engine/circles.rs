//! Tells of a turn that goes in circles (what counts as one: [`count`]). Whoever answers for the
//! member hears it once in a turn, with the facts and how to end the turn; the member hears it too,
//! when its engine takes messages while it works. Nothing is stopped by itself.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Result, bail};

use crate::app::App;
use crate::changes::git;
use crate::model::{Action, BOSS, Member, Run};

mod count;
use count::{Circle, Count, plain};

/// Watches one running turn.
#[derive(Clone)]
pub struct Circles(Arc<Watch>);

struct Watch {
    app: Arc<App>,
    member: Member,
    run_id: i64,
    begun: String,
    cwd: PathBuf,
    count: Mutex<Count>,
    /// A circle is being looked at, or was told.
    held: AtomicBool,
}

impl Circles {
    pub fn new(app: &Arc<App>, member: &Member, run: &Run, cwd: &Path) -> Self {
        Self(Arc::new(Watch {
            app: app.clone(),
            member: member.clone(),
            run_id: run.id,
            begun: run.started_at.clone(),
            cwd: cwd.into(),
            count: Mutex::default(),
            held: AtomicBool::new(false),
        }))
    }

    /// The agent does this now.
    pub fn next(&self, a: &Action) {
        let w = &self.0;
        if !a.is_step() || a.kind == "edit" || w.held.load(Ordering::SeqCst) {
            return;
        }
        let Some(circle) = w.count().step(&a.target) else { return };
        w.held.store(true, Ordering::SeqCst);
        let w = w.clone();
        // (git takes a moment)
        tokio::task::spawn_blocking(move || w.look(&circle));
    }

    /// It changes these files. Its own scratch and temp folders do not count: notes are no progress.
    pub fn changed(&self, files: &[String]) {
        let w = &self.0;
        let own = [w.app.scratch_dir(w.member.id), crate::runtime::leftovers::temp_dir(&w.app.cfg.home, w.member.id)];
        if files.iter().any(|f| !own.iter().any(|dir| within(&w.cwd.join(f), dir))) {
            w.count().changed();
        }
    }
}

impl Watch {
    fn count(&self) -> std::sync::MutexGuard<'_, Count> {
        self.count.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Tells of the circle, unless files did change: commands change files too, which only the
    /// task's folder shows.
    fn look(&self, circle: &Circle) {
        // (a folder that cannot be read says nothing against it)
        if changed_since(&self.cwd, circle.card, circle.since).unwrap_or(false) {
            self.count().changed();
            self.held.store(false, Ordering::SeqCst);
            return;
        }
        let minutes = chrono::DateTime::parse_from_rfc3339(&self.begun)
            .map(|t| (chrono::Utc::now() - t.to_utc()).num_minutes())
            .unwrap_or_default();
        tell_member(&self.app, self.member.id, self.run_id, &for_member(circle));
        let note = for_owner(&self.member, circle, minutes);
        crate::work::alerts::tell(&self.app, &self.member, "circles", &self.run_id.to_string(), note);
    }
}

/// Gives the running turn a word on the way, when its engine takes any. It is no message in the chat:
/// a turn that has ended needs it no more.
fn tell_member(app: &App, member_id: i64, run_id: i64, text: &str) {
    let running = app.running.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(input) = running.get(&member_id).filter(|h| h.run_id == run_id).and_then(|h| h.input.as_ref()) {
        let _ = input.send(text.into());
    }
}

/// Ends a member's running turn, or its wait for the next try after a broken connection, for the boss or for whoever answers for this thread.
pub fn stop(app: &App, group_id: i64, by: &str, name: &str) -> Result<Member> {
    let lead = app.db().lead(group_id)?.name;
    if by != BOSS && by != lead {
        bail!("only @{lead}, who answers for this thread, and the boss can stop a turn in it");
    }
    let member = app.member(group_id, name)?;
    if app.stop(member.id) {
        return Ok(member);
    }
    // (on its own line: the database is free again before others are told)
    let waited = app.db().stop_retry(member.id)?;
    if let Some(m) = waited {
        app.waiting_changed(group_id);
        app.emit_member(&m);
        return Ok(m);
    }
    Ok(member)
}

fn within(path: &Path, dir: &Path) -> bool {
    let [path, dir] = [path, dir].map(|p| plain(&p.to_string_lossy()));
    path.starts_with(&format!("{}/", dir.trim_end_matches('/')))
}

/// Whether the card's own folder (`quattro worktree`) has files or commits newer than `since`.
fn changed_since(cwd: &Path, card: i64, since: SystemTime) -> Result<bool> {
    let list = git(cwd, &["worktree", "list", "--porcelain"])?;
    let branch = format!("branch refs/heads/q/{card}-");
    let folder = list
        .split("\n\n")
        .find(|w| w.lines().any(|l| l.starts_with(&branch)))
        .and_then(|w| w.lines().next()?.strip_prefix("worktree "));
    let Some(folder) = folder.map(Path::new) else { return Ok(false) };
    let begun = since.duration_since(UNIX_EPOCH)?.as_secs();
    if !git(folder, &["log", "-1", "--first-parent", "--format=%H", &format!("--since=@{begun}")])?.is_empty() {
        return Ok(true);
    }
    let edited = git(folder, &["diff", "--name-only", "-z", "HEAD"])?;
    let new = git(folder, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut files = edited.split('\0').chain(new.split('\0')).filter(|f| !f.is_empty());
    Ok(files.any(|f| folder.join(f).metadata().and_then(|m| m.modified()).is_ok_and(|t| t >= since)))
}

// ---------------------------------------------------------------- what they read
// (English, as all that Quattro writes to members)

fn for_owner(member: &Member, c: &Circle, minutes: i64) -> String {
    let (name, card, opens, same) = (&member.name, c.card, c.opens, c.same.len());
    // (whoever hears about the owner of another thread cannot stop its turn)
    let end = if member.is_lead {
        "Only the boss can stop this turn.".to_string()
    } else {
        format!(
            "To end the turn: `quattro stop {name}`. Its files and its task stay as they are, and it goes on when you \
             write to it."
        )
    };
    format!(
        "[for you only] {name} seems to go in circles. Its turn has run for {minutes} min; it has opened #card-{card} \
         {opens} times and gone back to the same {same} files and commands in between, and no file has changed in that \
         time. Quattro stops nothing by itself. {end}"
    )
}

fn for_member(c: &Circle) -> String {
    format!(
        "[quattro] In this turn you have opened #card-{} {} times and gone back to the same {} files and commands in \
         between, and no file has changed in that time. If your memory of the turn was summed up on the way, what you \
         found out is lost each time: write it to a file in your scratch folder now, and go on from there.",
        c.card,
        c.opens,
        c.same.len()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Config;
    use crate::model::MessageKind;
    use crate::store::{MemberConfig, Store};

    fn setup(dir: &Path) -> (Arc<App>, Member, Member, Run) {
        let cfg = Config { home: dir.join("home"), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (lead, kai, run) = {
            let db = app.db();
            let g = db.create_group("demo", &dir.to_string_lossy()).unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &agy).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            let run = db.create_run(&kai, "").unwrap();
            (lead, kai, run)
        };
        (app, lead, kai, run)
    }

    fn notes(app: &App, lead: &Member) -> Vec<String> {
        app.db().pending(lead.id).unwrap().into_iter().filter(|m| m.kind == MessageKind::Note).map(|m| m.text).collect()
    }

    fn circle(since: SystemTime) -> Circle {
        Circle { card: 12, opens: 5, same: (0..11).map(|n| format!("{n}.rs")).collect(), since }
    }

    /// The steps of a turn that opens its task again and again.
    async fn go_round(c: &Circles, rounds: usize) {
        for _ in 0..rounds {
            c.next(&Action::new("run", "quattro card show 12"));
            (0..count::SAME).for_each(|n| c.next(&Action::new("read", format!("{n}.rs"))));
        }
        // the look at the folder is a task of its own
        for _ in 0..200 {
            if Arc::strong_count(&c.0) == 1 {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("the look at the folder did not end");
    }

    #[tokio::test]
    async fn the_owner_hears_once_with_the_facts_and_nothing_stops() {
        let dir = tempfile::tempdir().unwrap();
        let (app, lead, kai, run) = setup(dir.path());
        let circles = Circles::new(&app, &kai, &run, dir.path());
        go_round(&circles, count::OPENS - 1).await;
        // notes in its scratch folder are no progress, a file of the project is
        let scratch = app.scratch_dir(kai.id).join("notes.md").to_string_lossy().into_owned();
        circles.changed(&["src/a.rs".into()]);
        go_round(&circles, count::OPENS - 1).await;
        assert!(notes(&app, &lead).is_empty());
        circles.changed(&[scratch]);
        go_round(&circles, 12).await;
        let n = notes(&app, &lead);
        assert_eq!(n.len(), 1, "{n:?}");
        for fact in ["kai", "#card-12 5 times", "same 10 files", "0 min", "`quattro stop kai`"] {
            assert!(n[0].contains(fact), "{fact}: {}", n[0]);
        }
        assert!(notes(&app, &kai).is_empty());
        assert_eq!(app.db().run(run.id).unwrap().status, "running");
    }

    #[test]
    fn a_change_made_by_a_command_shows_in_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("demo");
        std::fs::create_dir(&repo).unwrap();
        let run = |at: &Path, args: &[&str]| git(at, args).unwrap();
        run(&repo, &["init", "-q"]);
        let commit = ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"];
        run(&repo, &commit);
        let old = SystemTime::now() - std::time::Duration::from_secs(60);
        // no folder of its own: nothing to see
        assert!(!changed_since(&repo, 12, old).unwrap());
        let tree = dir.path().join("12-a");
        run(&repo, &["worktree", "add", "-q", "-b", "q/12-a", &tree.to_string_lossy()]);
        // a commit, then a new file, each only when it is newer
        let later = SystemTime::now() + std::time::Duration::from_secs(60);
        assert!(changed_since(&repo, 12, old).unwrap());
        assert!(!changed_since(&repo, 12, later).unwrap());
        std::fs::write(tree.join("new.txt"), "x").unwrap();
        let file = std::fs::File::options().write(true).open(tree.join("new.txt")).unwrap();
        file.set_modified(later + std::time::Duration::from_secs(5)).unwrap();
        assert!(changed_since(&repo, 12, later).unwrap());
        assert!(!changed_since(&repo, 13, old).unwrap());
    }

    #[test]
    fn whoever_answers_for_the_thread_stops_a_turn_in_it_and_nobody_else() {
        let dir = tempfile::tempdir().unwrap();
        let (app, lead, kai, _) = setup(dir.path());
        let g = lead.group_id;
        for by in [BOSS, "lead"] {
            assert_eq!(stop(&app, g, by, "kai").unwrap().id, kai.id);
        }
        assert!(stop(&app, g, "kai", "lead").unwrap_err().to_string().contains("@lead"));
        // a thread of its own owner: not the project's lead
        let thread = app.db().begin_thread(g, "Footer", true, None).unwrap();
        let owner = app.db().member_by_name(thread.id, "kai").unwrap();
        app.db().set_work(thread.id, None, None, Some(owner.id)).unwrap();
        assert!(stop(&app, thread.id, "lead", "kai").is_err());
        assert!(stop(&app, thread.id, "kai", "lead").is_ok());
    }

    #[test]
    fn of_an_owner_the_projects_lead_hears_without_a_command_it_cannot_use() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _, kai, _) = setup(dir.path());
        let owner = Member { is_lead: true, ..kai.clone() };
        let c = circle(SystemTime::now());
        assert!(!for_owner(&owner, &c, 20).contains("quattro stop"));
        assert!(for_owner(&kai, &c, 20).contains("quattro stop kai"));
        // without a running turn there is nobody to tell
        tell_member(&app, kai.id, 1, &for_member(&c));
        assert!(app.db().pending(kai.id).unwrap().is_empty());
    }
}
