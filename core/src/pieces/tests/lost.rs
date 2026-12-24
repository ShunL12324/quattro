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
    let moved = git::forward(&b.dir, "main", &start, &made);
    assert!(matches!(moved, Err(Trouble::InTheWay(_))), "{moved:?}");
    for branch in ["main", "release"] {
        assert_eq!(sh(&b.dir, &["rev-parse", branch]), start);
    }
    assert_eq!((sh(&b.dir, &["status", "--porcelain"]).as_str(), b.dir.join("b.txt").exists()), ("", false));
    // nothing is left locked
    sh(&b.dir, &["switch", "-q", "main"]);
    git::forward(&b.dir, "main", &start, &made).unwrap();
    assert_eq!((sh(&b.dir, &["rev-parse", "main"]), read(&b.dir, "b.txt")), (made, "b".into()));
    assert_eq!(sh(&b.dir, &["status", "--porcelain"]), "");
}
