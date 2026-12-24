//! A core that ended between what git did and writing it down: the next try finds it. (With a core that is really
//! killed: `core/tests/killed.rs`.)

use super::*;
use crate::changes::{Answer, Query, Read, prepare};

/// Paths under "Changes", of the piece or of the whole post.
fn listed(b: &Bench, work: Option<Id>) -> Vec<String> {
    let post = work.is_none().then_some(b.post.0);
    let query = Query { post, work: work.map(|w| w.0), path: None, side: None };
    let Answer::List(list) = prepare(&b.store, None, query, Read::List).unwrap() else { panic!() };
    list.files.into_iter().map(|f| f.path).collect()
}

/// The merge of a branch that is checked out nowhere else, without a word in the database.
fn merge_unseen(b: &Bench, into: &Path, branch: &str) {
    let on = sh(into, &["symbolic-ref", "--short", "HEAD"]);
    assert!(git::merge(into, branch, &on, &merge_message(branch, "Part")).unwrap().is_some());
    assert!(b.store.write(|tx| tx.change_merges(b.post.0, None)).unwrap().is_empty());
}

#[test]
fn a_piece_that_is_in_keeps_its_changes_also_when_its_owner_goes_on() {
    for more in [false, true] {
        let b = bench(Some(""));
        let (work, kai) = b.piece("kai");
        b.does(kai, Act::Branch { work }).unwrap();
        commit(&b.folder(work), "b.txt", "b\n");
        merge_unseen(&b, &b.whole(), &b.row(work).branch.unwrap().name);
        b.pieces.after(&b.store, work.0).unwrap();
        assert_eq!(b.row(work).branch.unwrap().paths, ["b.txt"]);
        let mut all = vec!["b.txt"];
        if more {
            commit(&b.folder(work), "c.txt", "c\n");
            all.push("c.txt");
        }
        assert_eq!(listed(&b, Some(work)), all);
        b.done(work, kai).unwrap();
        b.solve().unwrap();
        b.end_runs();
        b.tidy();
        b.tidy();
        let branch = b.row(work).branch.unwrap();
        assert!(branch.merged);
        assert_eq!(
            (branch.paths.iter().map(String::as_str).collect::<Vec<_>>(), branch.added),
            (all.clone(), all.len() as i64)
        );
        assert_eq!(listed(&b, Some(work)), all);
        assert_eq!(listed(&b, None), all);
        let merges = sh(&b.dir, &["log", "--merges", "--format=%s"]);
        assert_eq!(merges.lines().count(), 1 + all.len(), "{merges}");
    }
}

#[test]
fn a_post_without_pieces_that_is_in_keeps_its_changes() {
    let b = bench(Some(""));
    let known = b.store.write(|tx| tx.post(b.post.0)).unwrap().unwrap();
    let whole = b.pieces.whole(&b.store, &b.dir, &known, "app").unwrap();
    commit(&b.whole(), "b.txt", "b\n");
    merge_unseen(&b, &b.dir, &whole.branch);
    b.solve().unwrap();
    b.end_runs();
    b.tidy();
    assert_eq!(sh(&b.dir, &["branch", "--format=%(refname:short)"]), "main");
    assert_eq!(listed(&b, None), ["b.txt"]);
}

#[test]
fn a_piece_that_changed_nothing_has_no_branch_also_when_that_was_removed_unseen() {
    let b = bench(Some(""));
    let (work, kai) = b.piece("kai");
    b.does(kai, Act::Branch { work }).unwrap();
    let (folder, branch) = (b.folder(work), b.row(work).branch.unwrap().name);
    b.done(work, kai).unwrap();
    b.end_runs();
    git::remove(&b.dir, &folder).unwrap();
    assert_eq!(git::delete_branch(&b.dir, &branch, "post-1/all").unwrap(), git::Branch::Gone);
    b.tidy();
    assert!(b.row(work).branch.is_none());
    assert!(listed(&b, None).is_empty(), "and the post's changes can be read");
}
