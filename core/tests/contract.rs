//! `contract/contract.ts` and the fixtures are what `contract.rs` says.
//! `UPDATE=1 cargo test -p quattro-core --features ts --test contract` writes contract.ts anew.

use std::path::{Path, PathBuf};

use quattro_core::contract::*;
use ts_rs::{Config, TS};

fn contract(file: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../contract").join(file)
}

fn typescript() -> String {
    let cfg = Config::default();
    let mut out =
        String::from("// Generated from core/src/contract.rs, do not edit. How to use it: contract/README.md\n");
    macro_rules! write {
        ($($t:ty),* $(,)?) => {$(
            out.push('\n');
            if let Some(docs) = <$t as TS>::docs() {
                out.push_str(&docs);
            }
            out.push_str("export ");
            out.push_str(&<$t as TS>::decl(&cfg));
            out.push('\n');
        )*};
    }
    write!(
        Id,
        Rev,
        Ms,
        Project,
        Member,
        Engine,
        Post,
        PostState,
        Origin,
        Line,
        Comment,
        Work,
        WorkState,
        Branch,
        Question,
        QuestionState,
        Session,
        Changed,
        SessionState,
        Tokens,
        Watch,
        Sync,
        Rows,
        FindResult,
        Found,
        ChangeKind,
        ChangeType,
        ChangedFile,
        ChangeList,
        FilePatch,
        EngineInfo,
        About,
        WeChat,
        WeChatState,
        WeChatAct,
        File,
        Now,
        Push,
        Request,
        Act,
        Did,
        Refused,
        Refusal,
        Core,
    );
    out
}

#[test]
fn typescript_is_current() {
    let (path, now) = (contract("contract.ts"), typescript());
    if std::env::var_os("UPDATE").is_some() {
        std::fs::write(&path, &now).unwrap();
    }
    let there = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
    assert!(there == now, "contract.ts is out of date: run this test with UPDATE=1");
}

#[test]
fn fixtures_fit() {
    for file in std::fs::read_dir(contract("fixtures")).unwrap() {
        let path = file.unwrap().path();
        let text = std::fs::read_to_string(&path).unwrap();
        let raw: serde_json::Value = serde_json::from_str(&text).unwrap();
        let sync: Sync = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        assert_eq!(serde_json::to_value(&sync).unwrap(), raw, "{}", path.display());
    }
}

#[test]
fn requests_read_as_written() {
    let r: Request =
        serde_json::from_str(r#"{ "key": "k1", "do": "say", "post": 1, "parent": null, "body": "hi" }"#).unwrap();
    assert_eq!(r.act, Act::Say { post: Id(1), parent: None, body: "hi".into() });
}
