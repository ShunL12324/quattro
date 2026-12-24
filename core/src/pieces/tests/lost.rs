//! Nothing that somebody made is lost: not the boss's, and not what a member leaves behind.

use super::*;

const ID: [&str; 4] = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

fn write(dir: &Path, file: &str, text: &str) {
    let path = dir.join(file);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn read(dir: &Path, file: &str) -> String {
    std::fs::read_to_string(dir.join(file)).unwrap()
}

/// A piece of kai's with its folder.
fn at_work(b: &Bench) -> (Id, Who, PathBuf) {
    let (work, kai) = b.piece("kai");
    b.does(kai, Act::Branch { work }).unwrap();
    (work, kai, b.folder(work))
}

fn said(b: &Bench) -> Vec<String> {
    let watch = Watch { post: Some(b.post), ..Watch::default() };
    b.store.sync(&watch).unwrap().rows.comment.into_iter().map(|c| c.body).collect()
}

fn repository(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    sh(dir, &["init", "-q", "-b", "main"]);
    commit(dir, "sample.txt", "made here");
}

#[test]
fn a_merge_does_not_replace_what_git_ignores() {
    let b = bench(Some("app"));
    commit(&b.dir, ".gitignore", "local.ini\ncache\n");
    let (work, kai, folder) = at_work(&b);
    write(&folder, "local.ini", "a template");
    write(&folder, "cache/x", "x");
    write(&folder, "new.txt", "new");
    sh(&folder, &["add", "-f", "local.ini", "cache/x"]);
    commit(&folder, "b.txt", "b");
    // in the post's own folder too
    let whole = b.whole();
    write(&whole, "local.ini", "the moderator's");
    b.done(work, kai).unwrap();
    assert_eq!((b.row(work).state, read(&whole, "local.ini").as_str()), (WorkState::Review, "the moderator's"));
    std::fs::remove_file(whole.join("local.ini")).unwrap();
    b.merge(work).unwrap();

    write(&b.dir, "local.ini", "the boss's");
    write(&b.dir, "cache", "a file of the boss's");
    let before = sh(&b.dir, &["rev-parse", "HEAD"]);
    let refused = b.solve().unwrap_err();
    assert!(refused.message.contains("app/cache, app/local.ini"), "{}", refused.message);
    assert_eq!(read(&b.dir, "local.ini"), "the boss's");
    assert_eq!(read(&b.dir, "cache"), "a file of the boss's");
    assert_eq!((sh(&b.dir, &["rev-parse", "HEAD"]), b.dir.join("b.txt").exists()), (before, false));
    std::fs::remove_file(b.dir.join("local.ini")).unwrap();
    std::fs::remove_file(b.dir.join("cache")).unwrap();
    b.solve().unwrap();
    assert_eq!((read(&b.dir, "local.ini"), read(&b.dir, "cache/x")), ("a template".into(), "x".into()));
    assert_eq!(sh(&b.dir, &["status", "--porcelain"]), "");
}

#[test]
fn an_owner_hears_of_what_does_not_go_along_and_what_is_left_is_kept() {
    let b = bench(Some(""));
    commit(&b.dir, ".gitignore", "*.pdf\nnode_modules/\ndist/\ndata/\n.env\n");
    write(&b.dir, ".env", "KEY=1");
    let (work, kai, folder) = at_work(&b);
    // made again by whoever needs it, or the boss's as well
    write(&folder, "node_modules/lib/doc.pdf", "x");
    write(&folder, "dist/app.js", "x");
    write(&folder, ".env", "KEY=1");
    commit(&folder, "b.txt", "b");
    let made = ["report.pdf", "dist/手册.pdf", "data/all.csv"];
    for file in made {
        write(&folder, file, "made here");
    }
    repository(&folder.join("sample"));
    let refused = b.done(work, kai).unwrap_err().message;
    assert!(refused.contains("commit on"), "{refused}");
    // (added as git does it: with a warning, and only its commit's number)
    commit(&folder, "c.txt", "c");
    let refused = b.done(work, kai).unwrap_err().message;
    for name in ["report.pdf", "dist/手册.pdf", "data/ (", "sample (a repository"] {
        assert!(refused.contains(name), "{name}: {refused}");
    }
    assert!(!refused.contains("node_modules") && !refused.contains("app.js") && !refused.contains(".env"), "{refused}");
    assert_eq!(b.row(work).state, WorkState::Doing);

    // it ends all the same
    b.does(b.moderator, Act::Drop { work, result: "Not needed".into() }).unwrap();
    b.end_runs();
    b.tidy();
    assert!(!folder.exists());
    let kept = b.pieces.kept.join(folder.file_name().unwrap());
    for file in made {
        assert_eq!(read(&kept, file), "made here");
    }
    assert_eq!(read(&kept, "sample/sample.txt"), "made here");
    assert_eq!(sh(&kept.join("sample"), &["log", "--format=%s"]), "sample.txt");
    assert!(!kept.join("node_modules").exists() && !kept.join("dist/app.js").exists());
    let told = said(&b).pop().unwrap();
    assert!(told.contains(&slashes(&kept)) && told.contains("\n\n- `") && told.contains("- `report.pdf`"), "{told}");
    b.tidy();
    assert_eq!(said(&b).iter().filter(|s| **s == told).count(), 1);
}

#[test]
fn a_moderator_hears_of_it_too_and_plain_leftovers_bother_nobody() {
    let b = bench(Some(""));
    commit(&b.dir, ".gitignore", "*.pdf\ntarget/\n*.log\n");
    let (work, kai, folder) = at_work(&b);
    commit(&folder, "b.txt", "b");
    write(&folder, "target/debug/x", "x");
    // a clone of something, as it came
    let from = b._temp.path().join("from");
    repository(&from);
    sh(&folder, &["clone", "-q", &from.to_string_lossy(), "target/dep"]);
    b.done(work, kai).unwrap();
    let whole = b.whole();
    write(&whole, "run.log", "x");
    write(&whole, "report.pdf", "made here");
    assert!(b.solve().unwrap_err().message.contains("report.pdf"));
    std::fs::remove_file(whole.join("report.pdf")).unwrap();
    b.solve().unwrap();
    b.end_runs();
    let before = said(&b);
    b.tidy();
    b.tidy();
    assert!(!folder.exists() && !whole.exists() && !b.pieces.kept.exists());
    assert_eq!(said(&b), before);
}

#[test]
fn the_bosss_own_worktree_on_a_drive_that_is_away_stays() {
    let b = bench(Some(""));
    let (own, away) = (b._temp.path().join("own"), b._temp.path().join("away"));
    sh(&b.dir, &["worktree", "add", "-q", "-b", "boss", &own.to_string_lossy()]);
    write(&own, "staged.txt", "staged");
    sh(&own, &["add", "staged.txt"]);
    std::fs::rename(&own, &away).unwrap();
    let (work, kai, folder) = at_work(&b);
    commit(&folder, "b.txt", "b");
    // one of ours that is gone is made again
    std::fs::remove_dir_all(&folder).unwrap();
    b.pieces.before(&b.store, work.0).unwrap();
    b.done(work, kai).unwrap();
    b.solve().unwrap();
    b.end_runs();
    b.tidy();
    b.tidy();
    assert!(!folder.exists());
    std::fs::rename(&away, &own).unwrap();
    assert_eq!(sh(&own, &["status", "--porcelain"]), "A  staged.txt");
    assert_eq!(sh(&b.dir, &["worktree", "list", "--porcelain"]).matches("worktree ").count(), 2);
}

#[test]
fn work_beside_the_branch_is_not_done_and_not_lost() {
    let b = bench(Some(""));
    let (work, kai, folder) = at_work(&b);
    let branch = b.row(work).branch.unwrap().name;
    sh(&folder, &["switch", "-q", "--detach"]);
    commit(&folder, "b.txt", "b");
    let at = sh(&folder, &["rev-parse", "HEAD"]);
    let refused = b.done(work, kai).unwrap_err().message;
    assert!(refused.contains(&at) && refused.contains(&format!("git switch {branch}")), "{refused}");
    sh(&folder, &["switch", "-q", "-c", "mine"]);
    assert!(b.done(work, kai).unwrap_err().message.contains("git merge mine"));
    sh(&folder, &["switch", "-q", &branch]);
    sh(&folder, &["merge", "-q", "mine"]);
    b.done(work, kai).unwrap();
    assert!(b.whole().join("b.txt").exists());

    // the moderator, in the post's folder
    let whole = b.whole();
    sh(&whole, &["switch", "-q", "--detach"]);
    commit(&whole, "c.txt", "c");
    assert!(b.solve().unwrap_err().message.contains("post-1/all"));
    sh(&whole, &["switch", "-q", "post-1/all"]);
    b.solve().unwrap();

    // dropped while it is beside: on a branch of its own, and not on the one it looked at
    b.end_runs();
    b.tidy();
    b.tidy();
    b.does(Who::Boss, Act::Say { post: b.post, parent: None, body: "再来".into() }).unwrap();
    let (work, _, folder) = at_work(&b);
    let branch = b.row(work).branch.unwrap().name;
    sh(&folder, &["switch", "-q", "mine"]);
    write(&folder, "half.txt", "half");
    let mine = sh(&b.dir, &["rev-parse", "mine"]);
    b.does(b.moderator, Act::Drop { work, result: "Not needed".into() }).unwrap();
    b.end_runs();
    b.tidy();
    assert!(!folder.exists());
    assert_eq!(sh(&b.dir, &["rev-parse", "mine"]), mine);
    assert_eq!(sh(&b.dir, &["show", &format!("{branch}-left:half.txt")]), "half");
    assert!(said(&b).pop().unwrap().contains(&format!("`{branch}-left`")));
}

#[test]
fn the_boss_changing_branches_meanwhile_moves_nothing_else() {
    let b = bench(Some(""));
    sh(&b.dir, &["branch", "release"]);
    let (work, kai, folder) = at_work(&b);
    commit(&folder, "b.txt", "b");
    b.done(work, kai).unwrap();
    // tried again and again while the merge goes on, the switch comes before it, after it, or not at all
    let main = || sh(&b.dir, &["rev-parse", "main"]);
    let (start, release) = (main(), sh(&b.dir, &["rev-parse", "release"]));
    let over = std::sync::atomic::AtomicBool::new(false);
    std::thread::scope(|s| {
        s.spawn(|| {
            while !over.load(std::sync::atomic::Ordering::SeqCst) {
                for to in ["release", "main"] {
                    let _ = git::git(&b.dir, &["switch", "-q", to]);
                }
            }
        });
        for _ in 0..12 {
            match git::merge(&b.dir, "post-1/all", "main", "Merge post-1/all: x") {
                Ok(Some(made)) => {
                    assert_eq!(main(), made);
                    break;
                }
                Ok(None) => panic!("it is not in"),
                Err(Trouble::No(_) | Trouble::InTheWay(_)) => assert_eq!(main(), start),
                Err(e) => panic!("{e:?}"),
            }
        }
        over.store(true, std::sync::atomic::Ordering::SeqCst);
    });
    assert_eq!(sh(&b.dir, &["rev-parse", "release"]), release);
}

#[test]
fn the_folder_has_another_branch_when_the_merge_is_ready() {
    let b = bench(Some(""));
    let start = sh(&b.dir, &["rev-parse", "main"]);
    let (work, kai, folder) = at_work(&b);
    commit(&folder, "b.txt", "b");
    b.done(work, kai).unwrap();
    // (the boss changed it after the first look)
    let made = sh(&b.dir, &[&ID[..], &["commit-tree", "post-1/all^{tree}", "-p", "main", "-m", "x"]].concat());
    sh(&b.dir, &["switch", "-q", "-c", "release"]);
    let moved = crate::forward::forward(&b.dir, "main", &start, &made);
    assert!(matches!(moved, Err(Trouble::InTheWay(_))), "{moved:?}");
    for branch in ["main", "release"] {
        assert_eq!(sh(&b.dir, &["rev-parse", branch]), start);
    }
    assert_eq!((sh(&b.dir, &["status", "--porcelain"]).as_str(), b.dir.join("b.txt").exists()), ("", false));
    // nothing is left locked
    sh(&b.dir, &["switch", "-q", "main"]);
    crate::forward::forward(&b.dir, "main", &start, &made).unwrap();
    assert_eq!((sh(&b.dir, &["rev-parse", "main"]), read(&b.dir, "b.txt")), (made, "b".into()));
    assert_eq!(sh(&b.dir, &["status", "--porcelain"]), "");
}

/// A piece that is in the post's branch, ready to be solved.
fn ready(b: &Bench, files: &[(&str, &str)]) {
    let (work, kai, folder) = at_work(b);
    for (file, text) in files {
        write(&folder, file, text);
    }
    commit(&folder, "merged.txt", "merged");
    b.done(work, kai).unwrap();
}

/// Runs with each step of a change of branches, in `sh`.
fn hook(repo: &Path, script: &str) {
    let hooks = repo.join(".git/hooks");
    sh(repo, &["config", "core.hooksPath", &hooks.to_string_lossy()]);
    let file = hooks.join("reference-transaction");
    std::fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
}

fn status(b: &Bench) -> String {
    sh(&b.dir, &["status", "--porcelain"])
}

#[test]
fn a_submodule_with_work_of_its_own_is_not_replaced() {
    let b = bench(Some(""));
    let from = b._temp.path().join("from");
    repository(&from);
    commit(&from, ".gitignore", "*.pdf\n");
    let from = from.to_string_lossy();
    sh(&b.dir, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &from, "child"]);
    commit(&b.dir, "x.txt", "x");
    let (work, kai, folder) = at_work(&b);
    sh(&folder, &["rm", "-q", "-f", "child"]);
    commit(&folder, "child", "a file");
    b.done(work, kai).unwrap();
    write(&b.dir, "child/evidence.pdf", "the only copy");
    assert!(b.solve().unwrap_err().message.contains("work of its own: child"));
    assert_eq!(read(&b.dir, "child/evidence.pdf"), "the only copy");
    std::fs::remove_file(b.dir.join("child/evidence.pdf")).unwrap();
    // as it was fetched it can be fetched again
    b.solve().unwrap();
    assert_eq!((read(&b.dir, "child"), status(&b)), ("a file".into(), String::new()));
}

#[test]
fn an_installer_is_not_taken_for_what_a_build_leaves() {
    let b = bench(Some(""));
    commit(&b.dir, ".gitignore", "dist/\nbin/\ntarget/\n");
    let (work, kai, folder) = at_work(&b);
    let left = ["bin/tool.exe", "target/release/app.exe", "dist/index.js"];
    let made = ["dist/app.exe", "bin/app-setup.exe", "target/release/bundle/nsis/app_1_x64-setup.exe", "dist/a.tar.gz"];
    for file in left.iter().chain(&made) {
        write(&folder, file, "x");
    }
    let refused = b.done(work, kai).unwrap_err().message;
    assert!(made.iter().all(|f| refused.contains(f)) && !left.iter().any(|f| refused.contains(f)), "{refused}");
    for file in made {
        std::fs::remove_file(folder.join(file)).unwrap();
    }
    b.done(work, kai).unwrap();
}

#[test]
fn the_bosss_worktree_with_a_branch_of_ours_stays() {
    let b = bench(Some(""));
    let (work, kai, folder) = at_work(&b);
    let branch = b.row(work).branch.unwrap().name;
    let (own, away) = (b._temp.path().join("own"), b._temp.path().join("away"));
    commit(&folder, "b.txt", "b");
    b.done(work, kai).unwrap();
    sh(&folder, &["switch", "-q", "--detach"]);
    sh(&b.dir, &["worktree", "add", "-q", &own.to_string_lossy(), &branch]);
    write(&own, "staged.txt", "staged");
    sh(&own, &["add", "staged.txt"]);
    sh(&b.dir, &["worktree", "lock", &own.to_string_lossy()]);
    std::fs::rename(&own, &away).unwrap();
    b.end_runs();
    b.tidy();
    assert!(!folder.exists() && b.row(work).branch.unwrap().folder.is_none());
    let told = said(&b).pop().unwrap();
    assert!(told.contains(&format!("`{branch}`")) && told.contains("/own`"), "{told}");
    std::fs::rename(&away, &own).unwrap();
    assert_eq!(sh(&own, &["status", "--porcelain"]), "A  staged.txt");
    assert_eq!(sh(&own, &["branch", "--show-current"]), branch);
}

#[test]
fn changing_branches_during_a_merge_is_refused_before_it_changes_a_file() {
    let b = bench(Some(""));
    sh(&b.dir, &["switch", "-q", "-c", "release"]);
    commit(&b.dir, "release.txt", "only there");
    sh(&b.dir, &["switch", "-q", "main"]);
    ready(&b, &[]);
    hook(
        &b.dir,
        "test \"$1\" = prepared && test ! -f .git/tried && touch .git/tried && git switch release && touch .git/went; true",
    );
    b.solve().unwrap();
    assert!(b.dir.join(".git/tried").exists() && !b.dir.join(".git/went").exists());
    assert_eq!((status(&b), b.dir.join("release.txt").exists()), (String::new(), false));
    assert_eq!(read(&b.dir, "merged.txt"), "merged");
}

#[cfg(windows)]
#[test]
fn a_merge_that_breaks_off_at_an_open_file_takes_back_what_it_wrote() {
    use std::os::windows::fs::OpenOptionsExt;
    let b = bench(Some(""));
    commit(&b.dir, "0.txt", "0");
    commit(&b.dir, "k.txt", "k");
    ready(&b, &[("0.txt", "zero"), ("a.txt", "revised"), ("new/z.txt", "z")]);
    write(&b.dir, "k.txt", "the boss's");
    let open = std::fs::OpenOptions::new().read(true).share_mode(1).open(b.dir.join("a.txt")).unwrap();
    assert!(b.solve().unwrap_err().message.contains("a.txt"));
    assert_eq!((status(&b).as_str(), read(&b.dir, "0.txt").as_str()), ("M k.txt", "0"));
    assert!(!b.dir.join("new").exists());
    drop(open);
    b.solve().unwrap();
    assert_eq!((read(&b.dir, "new/z.txt"), read(&b.dir, "k.txt")), ("z".into(), "the boss's".into()));
    assert_eq!(status(&b), "M k.txt");
}

/// As a core leaves it that was killed right after git changed the files.
#[test]
fn files_that_are_already_what_the_merge_brings_are_not_in_its_way() {
    let b = bench(Some(""));
    commit(&b.dir, "gone.txt", "x");
    let (work, kai, folder) = at_work(&b);
    write(&folder, "a.txt", "revised");
    std::fs::remove_file(folder.join("gone.txt")).unwrap();
    commit(&folder, "merged.txt", "merged");
    b.done(work, kai).unwrap();
    write(&b.dir, "a.txt", "revised");
    write(&b.dir, "merged.txt", "merged");
    std::fs::remove_file(b.dir.join("gone.txt")).unwrap();
    b.solve().unwrap();
    assert_eq!((status(&b).as_str(), read(&b.dir, "merged.txt").as_str()), ("", "merged"));
}

#[test]
fn a_merge_is_in_also_when_git_ends_before_it_says_so() {
    let b = bench(Some(""));
    ready(&b, &[]);
    hook(&b.dir, "test \"$1\" = committed && touch .git/in && while test ! -f .git/go; do sleep 0.05; done; true");
    let root = std::fs::canonicalize(&b.dir).unwrap();
    std::thread::scope(|s| {
        s.spawn(|| {
            let until = Instant::now() + Duration::from_secs(60);
            while !b.dir.join(".git/in").exists() && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(15));
            }
            let reached = b.dir.join(".git/in").exists();
            let mut system = sysinfo::System::new();
            let what = sysinfo::ProcessRefreshKind::nothing().with_cmd(sysinfo::UpdateKind::Always);
            system.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, what);
            let its = system.processes().values().filter(|p| {
                let here = |a: &std::ffi::OsString| Path::new(a).canonicalize().is_ok_and(|a| a == root);
                p.cmd().iter().any(|a| a == "update-ref") && p.cmd().iter().any(here)
            });
            let ended = its.filter(|p| p.kill()).count();
            std::fs::write(b.dir.join(".git/go"), "").unwrap();
            assert!(ended > 0, "git was not there to be ended (at the hook: {reached})");
        });
        b.solve().unwrap();
    });
    assert_eq!((status(&b).as_str(), read(&b.dir, "merged.txt").as_str()), ("", "merged"));
}

/// `a.txt` goes from "base" to "merged" by the merge, and `gone.txt` goes.
fn to_merge(b: &Bench) {
    write(&b.dir, "gone.txt", "x");
    commit(&b.dir, "a.txt", "base");
    let (work, kai, folder) = at_work(b);
    std::fs::remove_file(folder.join("gone.txt")).unwrap();
    commit(&folder, "a.txt", "merged");
    b.done(work, kai).unwrap();
}

#[test]
fn what_the_boss_has_not_committed_stops_a_merge_that_changes_it() {
    let b = bench(Some(""));
    to_merge(&b);
    let start = sh(&b.dir, &["rev-parse", "main"]);
    let own: [(&str, &[&[&str]]); 6] = [
        // deleted, or renamed in a file manager
        ("-", &[]),
        ("changed", &[]),
        // staged, and the file is something else by now
        ("draft", &[&["add", "a.txt"], &["merged"]]),
        ("draft", &[&["add", "a.txt"], &["base"]]),
        ("merged", &[&["add", "a.txt"], &["base"]]),
        ("base", &[&["rm", "-q", "--cached", "a.txt"]]),
    ];
    for (text, then) in own {
        write(&b.dir, "a.txt", text);
        if text == "-" {
            std::fs::remove_file(b.dir.join("a.txt")).unwrap();
        }
        for step in then {
            match step {
                [text] => write(&b.dir, "a.txt", text),
                _ => drop(sh(&b.dir, step)),
            }
        }
        let look = || {
            let file = std::fs::read_to_string(b.dir.join("a.txt")).ok();
            (status(&b), sh(&b.dir, &["ls-files", "-s"]), file, sh(&b.dir, &["rev-parse", "main"]))
        };
        let before = look();
        let refused = b.solve().unwrap_err().message;
        assert!(refused.contains("a.txt") && !refused.contains("gone.txt"), "{text} {then:?}: {refused}");
        assert_eq!(look(), before, "{text} {then:?}");
        assert_eq!(before.3, start);
        sh(&b.dir, &["reset", "-q", "--hard"]);
    }
    // staged as the merge brings it, there is nothing to lose
    write(&b.dir, "a.txt", "merged");
    sh(&b.dir, &["add", "a.txt"]);
    b.solve().unwrap();
    assert_eq!((status(&b), read(&b.dir, "a.txt")), (String::new(), "merged".into()));
}

#[cfg(windows)]
#[test]
fn a_file_that_cannot_be_deleted_stops_the_merge() {
    use std::os::windows::fs::OpenOptionsExt;
    let b = bench(Some(""));
    to_merge(&b);
    let start = sh(&b.dir, &["rev-parse", "main"]);
    let open = std::fs::OpenOptions::new().read(true).share_mode(1).open(b.dir.join("gone.txt")).unwrap();
    let refused = b.solve().unwrap_err().message;
    assert!(refused.contains("open that it deletes: gone.txt"), "{refused}");
    assert_eq!((status(&b), read(&b.dir, "a.txt")), (String::new(), "base".into()));
    assert_eq!(sh(&b.dir, &["rev-parse", "main"]), start);
    drop(open);
    b.solve().unwrap();
    assert_eq!((status(&b), b.dir.join("gone.txt").exists()), (String::new(), false));
}

#[test]
fn a_file_whose_name_only_changes_its_case_goes_in() {
    let b = bench(Some(""));
    commit(&b.dir, "readme.md", "x");
    let (work, kai, folder) = at_work(&b);
    sh(&folder, &["mv", "readme.md", "README.md"]);
    commit(&folder, "b.txt", "b");
    b.done(work, kai).unwrap();
    b.solve().unwrap();
    assert_eq!((status(&b), read(&b.dir, "README.md")), (String::new(), "x".into()));
}

/// The folder of a submodule stays behind when a merge takes it to another commit; the next one goes in all the same.
#[test]
fn a_submodule_goes_on_twice() {
    let b = bench(Some(""));
    let from = b._temp.path().join("from");
    repository(&from);
    sh(&b.dir, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &from.to_string_lossy(), "child"]);
    commit(&b.dir, "x.txt", "x");
    let start = sh(&b.dir, &["rev-parse", "main"]);
    let mut last = start;
    for text in ["1", "2"] {
        commit(&from, "sample.txt", text);
        let child = sh(&from, &["rev-parse", "HEAD"]);
        let index = b._temp.path().join("other-index");
        let other = |args: &[&str]| {
            let mut git = std::process::Command::new("git");
            let out = git.arg("-C").arg(&b.dir).args(args).env("GIT_INDEX_FILE", &index);
            String::from_utf8(out.output().unwrap().stdout).unwrap().trim().to_string()
        };
        other(&["read-tree", &last]);
        other(&["update-index", "--cacheinfo", &format!("160000,{child},child")]);
        let tree = other(&["write-tree"]);
        let made = sh(&b.dir, &[&ID[..], &["commit-tree", &tree, "-p", &last, "-m", "x"]].concat());
        crate::forward::forward(&b.dir, "main", &last, &made).unwrap();
        last = made;
    }
    assert_eq!(status(&b), "M child");
}

#[test]
fn a_lock_that_a_cut_off_git_left_is_named_and_stays() {
    let b = bench(Some(""));
    to_merge(&b);
    let locks = ["index.lock", "HEAD.lock", "refs/heads/main.lock"];
    for left in [&locks[..], &locks[..1], &locks[1..2], &locks[2..]] {
        for name in left {
            let file = std::fs::File::create(b.dir.join(".git").join(name)).unwrap();
            file.set_modified(std::time::SystemTime::now() - Duration::from_secs(12 * 60 + 5)).unwrap();
        }
        let refused = b.solve().unwrap_err().message;
        for name in locks {
            assert_eq!(refused.contains(&format!("{name} (for 12 min")), left.contains(&name), "{name}: {refused}");
            assert_eq!(b.dir.join(".git").join(name).exists(), left.contains(&name));
        }
        assert_eq!((status(&b), read(&b.dir, "a.txt")), (String::new(), "base".into()));
        for name in left {
            std::fs::remove_file(b.dir.join(".git").join(name)).unwrap();
        }
    }
    b.solve().unwrap();
    assert_eq!((status(&b), read(&b.dir, "a.txt")), (String::new(), "merged".into()));
}

#[test]
fn changes_in_the_projects_folder_instead_of_its_own_are_not_done() {
    let b = bench(Some(""));
    commit(&b.dir, "b.txt", "b");
    write(&b.dir, "b.txt", "the boss's");
    let (work, kai, folder) = at_work(&b);
    write(&b.dir, "a.txt", "in the wrong place");
    write(&b.dir, "new.txt", "too");
    let done = |key: &str| {
        let act = Act::Done { work, result: "It works".into() };
        match b.pieces.act(&b.store, kai, &Request { key: key.into(), act }) {
            Ok(_) => String::new(),
            Err(Error::Refused(r)) => r.message,
            Err(e) => panic!("{e:?}"),
        }
    };
    let refused = done("once");
    for part in ["a.txt, new.txt", &slashes(&folder), "by hand"] {
        assert!(refused.contains(part), "{part}: {refused}");
    }
    assert!(!refused.contains("b.txt"), "{refused}");
    assert_eq!((done("once"), b.row(work).state), (refused, WorkState::Doing), "its answer was lost");
    assert_eq!(status(&b), "M a.txt\n M b.txt\n?? new.txt");
    // it was the boss
    assert_eq!((done("twice"), b.row(work).state), (String::new(), WorkState::Done));
    // the moderator hears of new ones only
    write(&b.dir, "c.txt", "c");
    let refused = b.solve().unwrap_err().message;
    assert!(refused.contains(": c.txt. If") && !refused.contains("a.txt"), "{refused}");
    b.solve().unwrap();
}

#[test]
fn what_is_done_in_its_own_folder_is_not_held_up_by_the_bosss_changes() {
    let b = bench(Some(""));
    let (work, kai, folder) = at_work(&b);
    commit(&folder, "b.txt", "b");
    write(&b.dir, "boss.txt", "the boss's");
    b.done(work, kai).unwrap();
    b.solve().unwrap();
    assert_eq!(status(&b), "?? boss.txt");
}

#[test]
fn the_closing_words_wake_nobody() {
    let b = bench(Some(""));
    ready(&b, &[]);
    b.end_runs();
    schedule::start(&b.store, 9).unwrap();
    let solve = Act::Solve {
        post: b.post,
        result: "Done".into(),
        todo: None,
        title: None,
        section: None,
        body: Some("@kai wrote the text.".into()),
        replaces: vec![],
    };
    b.does(b.moderator, solve).unwrap();
    b.end_runs();
    assert!(said(&b).iter().any(|s| s == "@kai wrote the text."));
    assert_eq!(schedule::start(&b.store, 9).unwrap().len(), 0);
}
