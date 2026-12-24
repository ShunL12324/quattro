//! What happens to a post while something is being merged, joined, waited for or removed.

use super::*;
use crate::store::Why;

/// Another post of the bench's project, with its moderator at work.
fn another(b: &Bench, body: &str) -> (Id, Who) {
    let project = b.store.write(|tx| tx.post(b.post.0)).unwrap().unwrap().project;
    let post = b.does(Who::Boss, Act::Post { project, body: body.into(), origin: None }).unwrap();
    let given = schedule::start(&b.store, 9).unwrap();
    let run = given.iter().find(|g| g.session.post == post.0).unwrap();
    (post, Who::Session(run.session.id))
}

fn row(b: &Bench, post: Id) -> Post {
    b.store.write(|tx| tx.post(post.0)).unwrap().unwrap()
}

fn say(b: &Bench, post: Id, body: &str) -> Id {
    b.does(Who::Boss, Act::Say { post, parent: None, body: body.into() }).unwrap()
}

fn solve(b: &Bench, who: Who, post: Id) -> Result<Id, Refused> {
    b.does(
        who,
        Act::Solve {
            post,
            result: "Done".into(),
            todo: None,
            title: None,
            section: None,
            body: None,
            replaces: vec![],
        },
    )
}

fn end(b: &Bench, who: Who) {
    let Who::Session(id) = who else { panic!() };
    let open = b.store.open_turns().unwrap().into_iter().find(|o| o.session == id).unwrap();
    flow::end(&b.store, id, open.turn, None).unwrap();
}

/// Kai's piece with a file of its own, committed.
fn written(b: &Bench) -> (Id, Who) {
    let (work, kai) = b.piece("kai");
    b.does(kai, Act::Branch { work }).unwrap();
    commit(&b.folder(work), "b.txt", "b\n");
    (work, kai)
}

/// Does `act`, and `other` right after git moved the merged branch forward, before that is written down.
fn while_merging<T: Send>(b: &Bench, act: impl FnOnce() -> T + Send, other: impl FnOnce()) -> T {
    let (at, go) = (b._temp.path().join("at"), b._temp.path().join("go"));
    let hook = b.dir.join(".git/hooks/post-merge");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    let wait = format!(
        "#!/bin/sh\n: > '{}'\nn=0\nwhile [ ! -e '{}' ] && [ $n -lt 200 ]; do sleep 0.1; n=$((n+1)); done\n",
        slashes(&at),
        slashes(&go)
    );
    std::fs::write(&hook, wait).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let did = std::thread::scope(|s| {
        let acting = s.spawn(act);
        let since = Instant::now();
        while !at.exists() {
            assert!(since.elapsed() < Duration::from_secs(20) && !acting.is_finished(), "nothing was merged");
            std::thread::sleep(Duration::from_millis(10));
        }
        other();
        std::fs::write(&go, "").unwrap();
        acting.join().unwrap()
    });
    for file in [hook, at, go] {
        std::fs::remove_file(file).unwrap();
    }
    did
}

#[test]
fn what_the_boss_says_while_the_post_goes_in_keeps_it_open() {
    let b = bench(Some(""));
    let (work, kai) = written(&b);
    b.done(work, kai).unwrap();
    let refused = while_merging(&b, || b.solve(), || assert!(say(&b, b.post, "And in blue").0 > 0)).unwrap_err();
    assert!(refused.code == Refusal::Conflict && refused.message.contains("And in blue"), "{refused:?}");
    assert_ne!(row(&b, b.post).state, PostState::Done);
    assert!(b.dir.join("b.txt").exists());
    // it has read it by now, and nobody is woken for it again
    b.solve().unwrap();
    b.end_runs();
    let given = schedule::start(&b.store, 9).unwrap();
    assert!(given.iter().flat_map(|g| &g.wakes).all(|w| w.why != Why::Said));
}

#[test]
fn what_was_said_before_the_solve_is_read_first() {
    let b = bench(Some(""));
    say(&b, b.post, "And in blue");
    // passed on to the run, whose engine has not taken it yet
    let Who::Session(id) = b.moderator else { panic!() };
    b.store
        .write(|tx| {
            let given = flow::take(tx, id)?.unwrap();
            tx.on_the_way(id, None, &given.wakes)
        })
        .unwrap();
    assert!(b.solve().unwrap_err().message.contains("And in blue"));
    b.solve().unwrap();
}

#[test]
fn what_is_said_to_the_owner_while_its_piece_goes_in_is_done_too() {
    let b = bench(Some(""));
    let (work, kai) = written(&b);
    let words = || drop(b.does(Who::Boss, Act::Say { post: b.post, parent: Some(work), body: "In blue".into() }));
    let refused = while_merging(&b, || b.done(work, kai), words).unwrap_err();
    assert!(refused.message.contains("In blue"), "{refused:?}");
    assert_eq!(b.row(work).state, WorkState::Doing);
    // nothing more to change: what went in before still counts as its own
    b.done(work, kai).unwrap();
    let branch = b.row(work).branch.unwrap();
    assert!(branch.merged && branch.paths == ["b.txt"], "{branch:?}");
}

#[test]
fn a_piece_that_goes_in_is_not_dropped_meanwhile() {
    let b = bench(Some(""));
    let (work, kai) = written(&b);
    std::thread::scope(|s| {
        let mut dropped = None;
        while_merging(
            &b,
            || b.done(work, kai),
            || {
                dropped = Some(s.spawn(|| b.does(b.moderator, Act::Drop { work, result: "No".into() })));
                std::thread::sleep(Duration::from_millis(300));
            },
        )
        .unwrap();
        assert_eq!(dropped.unwrap().join().unwrap().unwrap_err().code, Refusal::Conflict);
    });
    assert!(!b.row(work).dropped && b.whole().join("b.txt").exists());
}

#[test]
fn a_post_joined_to_one_that_is_being_solved_is_not_lost() {
    let b = bench(Some(""));
    let (work, kai) = written(&b);
    b.done(work, kai).unwrap();
    let (other, _) = another(&b, "The gap in it");
    let join = || assert!(b.does(Who::Boss, Act::Join { post: other, into: b.post }).is_ok());
    let refused = while_merging(&b, || b.solve(), join).unwrap_err();
    assert!(refused.message.contains("The gap in it"), "{refused:?}");
    assert_eq!((row(&b, b.post).state, row(&b, other).joined), (PostState::Doing, Some(b.post)));
}

#[test]
fn a_post_joined_to_another_while_it_goes_in_stays_joined() {
    let b = bench(Some(""));
    let (work, kai) = written(&b);
    b.done(work, kai).unwrap();
    let (other, _) = another(&b, "The same");
    let join = || assert!(b.does(Who::Boss, Act::Join { post: b.post, into: other }).is_ok());
    assert_eq!(while_merging(&b, || b.solve(), join).unwrap_err().code, Refusal::Conflict);
    assert_eq!(row(&b, b.post).joined, Some(other));
}

#[test]
fn all_the_boss_wrote_goes_along_with_a_joined_post() {
    let b = bench(Some(""));
    let (work, kai) = written(&b);
    b.done(work, kai).unwrap();
    say(&b, b.post, "And in blue");
    let (other, two) = another(&b, "The same");
    let said = b.does(Who::Boss, Act::Join { post: b.post, into: other }).unwrap();
    let told = b.store.write(|tx| tx.comment(said.0)).unwrap().unwrap().body;
    assert!(told.starts_with("#1\n\nDo it") && told.contains("And in blue"), "{told}");
    // and what is not in the project yet is not forgotten on its branch
    let Who::Session(id) = two else { panic!() };
    let read = |tx: &Tx| {
        let session = tx.session(id)?.unwrap();
        crate::run::thread(tx, &b.dir, other.0, &session, None)
    };
    let read = b.store.write(read).unwrap().whole();
    assert!(read.contains("post-1/all"), "{read}");
    b.end_runs();
    b.tidy();
    b.tidy();
    assert_eq!(sh(&b.dir, &["show", "post-1/all:b.txt"]), "b");
}

#[test]
fn two_posts_joined_to_each_other_leave_one() {
    let b = bench(None);
    let (other, two) = another(&b, "The same");
    b.does(b.moderator, Act::Join { post: b.post, into: other }).unwrap();
    assert_eq!(b.does(two, Act::Join { post: other, into: b.post }).unwrap_err().code, Refusal::Conflict);
    assert_eq!(row(&b, other).state, PostState::Doing);
}

#[test]
fn joining_posts_makes_no_circle_of_waiting() {
    let b = bench(None);
    let (second, two) = another(&b, "Two");
    let (third, three) = another(&b, "Three");
    // two waits for one, three for two; then one becomes a part of three
    b.does(two, Act::Wait { post: second, other: b.post }).unwrap();
    b.does(three, Act::Wait { post: third, other: second }).unwrap();
    b.does(b.moderator, Act::Join { post: b.post, into: third }).unwrap();
    b.end_runs();
    assert_eq!((row(&b, second).waits_for, row(&b, third).waits_for), (Some(third), None));
    let given = schedule::start(&b.store, 9).unwrap();
    assert_eq!((given.len(), given[0].session.post), (1, third.0));
}

#[test]
fn who_has_the_folder_does_not_wait_for_who_waits_for_the_folder() {
    for solve_first in [true, false] {
        let b = bench(Some(""));
        let (other, two) = another(&b, "And this");
        b.does(b.moderator, Act::Place { post: b.post }).unwrap();
        b.does(two, Act::Place { post: other }).unwrap();
        std::fs::write(b.dir.join("a.txt"), "half").unwrap();
        let own = b.store.write(|tx| tx.whole(other.0)).unwrap().unwrap().folder.unwrap();
        commit(Path::new(&own), "a.txt", "one\ntwo\nthree\nfour\n");
        let wait = || b.does(b.moderator, Act::Wait { post: b.post, other });
        if solve_first {
            assert_eq!(solve(&b, two, other).unwrap_err().code, Refusal::Conflict);
            end(&b, two);
            let refused = wait().unwrap_err();
            assert!(refused.code == Refusal::Conflict && refused.message.contains("#2"), "{refused:?}");
        } else {
            wait().unwrap();
            end(&b, b.moderator);
            assert_eq!(solve(&b, two, other).unwrap_err().code, Refusal::Conflict);
            end(&b, two);
            // the one that has the folder is to go on
            let given = schedule::start(&b.store, 9).unwrap();
            assert_eq!((given.len(), given[0].session.post, given[0].wakes[0].why), (1, b.post.0, Why::Idle));
        }
        assert_eq!((row(&b, b.post).waits_for, row(&b, other).waits_for), (None, Some(b.post)));
        commit(&b.dir, "a.txt", "zero\none\ntwo\nthree\n");
        b.solve().unwrap();
        assert_eq!(schedule::start(&b.store, 9).unwrap()[0].wakes[0].why, Why::Free);
        solve(&b, two, other).unwrap();
    }
}

#[test]
fn a_solved_post_does_not_take_the_projects_folder() {
    let b = bench(None);
    b.solve().unwrap();
    assert_eq!(b.does(b.moderator, Act::Place { post: b.post }).unwrap_err().code, Refusal::Conflict);
    assert_eq!(b.store.write(|tx| tx.works_there(1)).unwrap(), None);
}

#[test]
fn a_post_opened_again_keeps_its_folder() {
    let b = bench(Some(""));
    let (work, kai) = written(&b);
    b.done(work, kai).unwrap();
    b.solve().unwrap();
    b.end_runs();
    b.tidy();
    // it was seen that the folder can go; before it does, the boss writes and work goes on there
    let left = b.pieces.untidy(&b.store).unwrap();
    assert!(!left.is_empty());
    say(&b, b.post, "More");
    let (work, rex) = b.piece("rex");
    b.does(rex, Act::Branch { work }).unwrap();
    b.pieces.tidy(&b.store, &left);
    assert!(b.whole().exists());
    commit(&b.folder(work), "c.txt", "c");
    b.done(work, rex).unwrap();
    b.solve().unwrap();
    assert!(b.dir.join("c.txt").exists());
}

#[test]
fn a_project_removed_while_something_goes_in_comes_back_whole() {
    for solving in [false, true] {
        let b = bench(Some(""));
        let project = row(&b, b.post).project;
        let (work, kai) = written(&b);
        if solving {
            b.done(work, kai).unwrap();
        }
        let act = || if solving { b.solve() } else { b.done(work, kai) };
        std::thread::scope(|s| {
            let mut removed = None;
            let did = while_merging(&b, act, || {
                removed = Some(s.spawn(|| b.pieces.remove(&b.store, Who::Boss, project, true, "remove").unwrap()));
                std::thread::sleep(Duration::from_millis(300));
            });
            // (git is let finish; whether that is still written down depends on who is first)
            assert!(did.is_ok() || !solving || did.unwrap_err().code == Refusal::Gone);
            removed.unwrap().join().unwrap();
        });
        // added again before the last run has ended: it is not taken away after that
        let add = || b.does(Who::Boss, Act::Project { path: b.dir.to_string_lossy().into_owned() });
        if !b.store.open_turns().unwrap().is_empty() {
            assert_eq!(add().unwrap_err().code, Refusal::Conflict);
        }
        b.end_runs();
        assert!(b.store.write(|tx| tx.project(project.0)).unwrap().is_none());
        b.tidy();
        assert_eq!(add().unwrap(), project);
        assert!(if solving { b.dir.join("b.txt").exists() } else { b.whole().join("b.txt").exists() });
        if row(&b, b.post).state != PostState::Done {
            b.does(Who::Boss, Act::Resume { post: b.post, work: None }).unwrap();
            schedule::start(&b.store, 9).unwrap();
            b.solve().unwrap();
        }
        assert!(b.dir.join("b.txt").exists() && b.row(work).branch.unwrap().merged);
    }
}

#[test]
fn what_the_boss_says_to_a_member_is_heard_before_the_solve() {
    let b = bench(None);
    let (work, kai) = b.piece("kai");
    b.done(work, kai).unwrap();
    end(&b, kai);
    say(&b, b.post, "@kai In blue");
    assert!(b.solve().unwrap_err().message.contains("kai"));
    end(&b, b.moderator);
    // once kai had it, the moderator is woken to see to the rest
    b.end_runs();
    schedule::start(&b.store, 9).unwrap();
    b.end_runs();
    let given = schedule::start(&b.store, 9).unwrap();
    assert!(given.iter().any(|g| Who::Session(g.session.id) == b.moderator), "{:?}", row(&b, b.post));
    b.solve().unwrap();
}
