//! How long the lists and a search take with many posts. Fails when they become slow.

use std::time::{Duration, Instant};

use super::Store;
use crate::contract::{Id, Rev, Watch};

const POSTS: i64 = 500;
const COMMENTS: i64 = 20;

/// What members and the boss write: prose in both languages, lists, paths and code.
const PARTS: [&str; 10] = [
    "搜索现在会在标题、结果、正文和评论里找，所有词都要出现，顺序不限。先量了一遍，慢在每次都重新排序。",
    "I looked at how the rows get here: the core sends what changed since the last `rev`, and the app keeps the rest.",
    "- 窄窗口下标题会截断，悬停能看到全文\n- 深色和浅色都看过，对比度够\n- 键盘可以走到每一行",
    "```rust\nlet hits = store.find(project, &query)?;\nassert!(hits.len() <= 50);\n```",
    "改了 `app/src/pages/Home.tsx` 和 `core/src/store.rs`，测试通过，没有动别的地方。",
    "The test failed on Windows only, because the folder was still held by a process that had not ended yet.",
    "@kai 这里的边界情况你看一下：帖子还没有版主的回复时，这一行显示什么？我建议显示正文第一句。",
    "旧数据打开没有问题。升级是一次事务，中途断电也只会停在升级前，不会留下一半。",
    "| 情况 | 之前 | 之后 |\n| --- | --- | --- |\n| 打开 | 320 ms | 90 ms |\n| 搜索 | 210 ms | 40 ms |",
    "Not done: the notification on macOS. It needs a signed build, so I left it and wrote down how to check it.",
];

/// `count` parts, others for each `seed`.
fn text(seed: i64, count: i64) -> String {
    let part = |i| PARTS[usize::try_from((seed * 7 + i * 3 + seed / 10 * i) % 10).unwrap()];
    (0..count).map(part).collect::<Vec<_>>().join("\n\n")
}

/// Solved posts as a year leaves them, on disk; each was looked at after half of its comments.
fn many(folder: &std::path::Path) -> Store {
    let store = Store::open(&folder.join("quattro.db")).unwrap();
    let mut conn = store.conn();
    let tx = conn.transaction().unwrap();
    tx.execute_batch(
        "update meta set rev = 1;
        insert into project (id,rev,name,path,sections) values (1, 1, 'Quattro', '/quattro', 'Feature');
        insert into member (id, rev, project, name, form, engine) values
            (1, 1, 1, 'kai', 'band', 'claude'), (2, 1, 1, 'mira', 'chain', 'claude'), (3, 1, 1, 'vic', 'coil', 'claude');",
    )
    .unwrap();
    for post in 1..=POSTS {
        let at = post * 1000;
        tx.execute(
            "insert into post (id, rev, key, project, n, title, body, moderator, created_at, active_at, closed_at,
                result, seen_at) values (?1, 1, 'p' || ?1, 1, ?1, ?2, ?3, 3, ?4, ?4 + 20, ?4 + 20, ?5, ?4 + 10)",
            (post, format!("第 {post} 件事：列表在窄窗口下看不全"), text(post, 2), at, "改好了，测试通过"),
        )
        .unwrap();
        for member in 1..=3 {
            tx.execute(
                "insert into session (rev, post, member, token) values (1, ?1, ?2, ?1 || '-' || ?2)",
                [post, member],
            )
            .unwrap();
            let session = tx.last_insert_rowid();
            for _ in 0..4 {
                let sql = "insert into turn (session, started_at, ended_at, input) values (?1, 0, 1, 900)";
                tx.execute(sql, [session]).unwrap();
                let turn = tx.last_insert_rowid();
                tx.execute("insert into wake (session, turn, done) values (?1, ?2, 1)", [session, turn]).unwrap();
            }
        }
        for i in 1..=COMMENTS {
            // (every fifth is the boss's, and short)
            let author = (i % 5 != 0).then_some(i % 3 + 1);
            let body =
                if author.is_some() { text(post * COMMENTS + i, 2 + i % 7) } else { "好，就这样改".into() };
            let sql = "insert into comment (rev, key, post, author, body, created_at) values (1, '', ?1, ?2, ?3, ?4)";
            tx.execute(sql, (post, author, body, at + i)).unwrap();
        }
    }
    tx.execute("update comment set body = body || ' Zanzibar' where id = 4321", []).unwrap();
    tx.commit().unwrap();
    drop(conn);
    store
}

/// The best of five: whatever else the computer does only adds time.
fn best<T>(what: &str, limit: u64, f: impl Fn() -> T) -> T {
    let runs = (0..5).map(|_| {
        let start = Instant::now();
        let out = f();
        (start.elapsed(), out)
    });
    let (took, out) = runs.min_by_key(|r| r.0).unwrap();
    println!("{what}: {took:.1?}");
    assert!(took < Duration::from_millis(limit), "{what} took {took:?}, more than {limit} ms");
    out
}

#[test]
fn five_hundred_solved_posts_are_quick() {
    let folder = tempfile::tempdir().unwrap();
    let store = many(folder.path());

    let lists = |since| {
        let sync = store.sync(&Watch { db: Some(store.db.clone()), since, ..Watch::default() }).unwrap();
        (serde_json::to_string(&sync).unwrap(), sync)
    };
    let (_, all) = best("all lists", 600, || lists(Rev(0)));
    assert_eq!(all.rows.post.len(), 500);
    assert!(all.rows.post.iter().all(|p| p.fresh == 8), "ten came since, two of them the boss's");
    // (a change counts in its own post only, not through all comments)
    let rev = store.write(|tx| tx.news(250).map(|()| tx.rev)).unwrap();
    let (_, one) = best("one post changed", 20, || lists(Rev(rev.0 - 1)));
    assert_eq!(one.rows.post.len(), 1);

    for (what, words, count) in [
        ("a common word", "测试", 50),
        ("two common words", "测试 rows", 50),
        ("a rare word", "zanzibar", 1),
        ("a word that is nowhere", "quagga", 0),
        ("words of which one is nowhere", "测试 quagga", 5),
        ("a sentence that is nowhere", "为什么升级以后旧数据打不开还要等很久才有提醒", 0),
    ] {
        let hits = best(&format!("search for {what}"), 600, || store.find(Id(1), words, None).unwrap());
        assert_eq!(hits.items.len(), count, "{what}");
    }
}
