//! Why a post stopped, in the boss's words. The pages say the same (`stop.trouble` in `app/src/text.ts`), with a
//! button to go on where the phone takes a reply.

use std::sync::LazyLock;

use regex::{Regex, RegexBuilder};
use serde::Deserialize;

use super::words::Words;

#[derive(Deserialize)]
struct Known {
    quota: String,
    #[serde(rename = "notQuota")]
    not_quota: String,
    kinds: Vec<(String, String)>,
    engines: Vec<(String, String)>,
}

struct Patterns {
    quota: Regex,
    not_quota: Regex,
    kinds: Vec<(String, Regex)>,
    engines: Vec<(String, Regex)>,
}

static PATTERNS: LazyLock<Patterns> = LazyLock::new(|| {
    let known: Known = serde_json::from_str(include_str!("../../../contract/trouble.json")).expect("trouble.json");
    let regex = |w: &str| RegexBuilder::new(w).case_insensitive(true).build().expect("trouble.json");
    let all = |list: Vec<(String, String)>| list.into_iter().map(|(name, w)| (name, regex(&w))).collect();
    Patterns {
        quota: regex(&known.quota),
        not_quota: regex(&known.not_quota),
        kinds: all(known.kinds),
        engines: all(known.engines),
    }
});

fn kind(error: &str) -> &'static str {
    let known = &*PATTERNS;
    if known.quota.is_match(&known.not_quota.replace(error, "")) {
        return "quota";
    }
    known.kinds.iter().find(|(_, w)| w.is_match(error)).map_or("unknown", |(kind, _)| kind)
}

/// What happened, and what the boss has to do.
pub fn stopped(words: Words, error: Option<&str>) -> String {
    let named = error.and_then(|e| PATTERNS.engines.iter().find(|(_, w)| w.is_match(e)));
    let engine = named.map(|(engine, _)| match &**engine {
        "claude" => "Claude",
        "codex" => "Codex",
        _ => "Antigravity",
    });
    let (what, todo) = if words.english { english(error, engine) } else { chinese(error, engine) };
    if words.english { format!("Stopped: {what}. {todo}.") } else { format!("停下了：{what}。{todo}。") }
}

fn chinese(error: Option<&str>, engine: Option<&str>) -> (String, &'static str) {
    let it = engine.map_or("引擎".into(), |e| format!("{e} "));
    let Some(error) = error else {
        return ("没人知道怎么接着做".into(), "您回一句就继续");
    };
    match kind(error) {
        "quota" => ("额度已用完".into(), "额度恢复后，回一句就继续"),
        "disk" => ("电脑磁盘满了".into(), "在电脑上清出一些空间，再回一句就继续"),
        "folder" => ("成员的工作文件夹没准备好".into(), "回一句，让版主查一下"),
        "tooLong" => ("对话或附件太大，引擎装不下了".into(), "接着做多半还会停，最好另发一帖，写上要紧的"),
        "refused" => (format!("{it}不肯接着做这件事"), "换个说法回复一句"),
        "trust" => (
            format!("{it}还不信任这个文件夹"),
            "先回一句再试；还停，就在电脑上打开这一帖，点「看原话」，到里面写的文件夹打开它一次，选信任",
        ),
        "notInstalled" => {
            let it = engine.map_or("要用的引擎".into(), |e| format!(" {e}"));
            (format!("电脑上没找到{it}"), "在电脑上装好，再回一句就继续")
        }
        "pay" => (format!("{it}账号的余额或套餐不够用"), "充值或换套餐后，回一句就继续"),
        "model" => ("成员用的模型现在用不了".into(), "先回一句再试；还停，常驻成员可以在电脑上的「成员」页换个模型"),
        "service" => (format!("{it}的服务出了问题，不是您这边的事"), "过一会儿回一句就继续"),
        "signIn" => (format!("{it}没登录，或者登录过期了"), "在电脑上重新登录，再回一句就继续"),
        "network" => ("网络断了，连不上引擎的服务".into(), "看看电脑的网络和代理，通了再回一句就继续"),
        "cut" => ("成员没跑起来，或者中途断了".into(), "回一句就接着做"),
        _ => ("引擎出了错，没认出是哪一种".into(), "先回一句再试；还停，就在电脑上打开这一帖，点「看原话」"),
    }
}

fn english(error: Option<&str>, engine: Option<&str>) -> (String, &'static str) {
    let (it, of) = (engine.unwrap_or("the engine"), engine.unwrap_or("engine"));
    let Some(error) = error else {
        return ("nobody knew how to go on".into(), "Reply to go on");
    };
    match kind(error) {
        "quota" => ("usage limit reached".into(), "Reply once the limit resets to go on"),
        "disk" => ("the disk is full".into(), "Free up some space on the computer, then reply to go on"),
        "folder" => {
            ("the member's working folder could not be prepared".into(), "Reply and ask the moderator to look into it")
        }
        "tooLong" => (
            "the conversation or its attachments are too large for the engine".into(),
            "Going on will probably stop again; better to start a new post with what matters",
        ),
        "refused" => (format!("{it} refused to go on with this"), "Reply in other words"),
        "trust" => (
            format!("{it} does not trust this folder yet"),
            "Reply to try again; if it stops again, open this post on the computer, press Details, open it once in the \
             folder named there and choose to trust it",
        ),
        "notInstalled" => {
            (format!("{it} was not found on the computer"), "Install it on the computer, then reply to go on")
        }
        "pay" => (
            format!("the {of} account is out of credit, or its plan does not cover this"),
            "Add credit or change the plan, then reply to go on",
        ),
        "model" => (
            "the member's model cannot be used right now".into(),
            "Reply to try again; if it stops again, a standing member's model can be changed under Members on the computer",
        ),
        "service" => (format!("the {of} service has a problem, nothing on your side"), "Reply in a while to go on"),
        "signIn" => (
            format!("{it} is not signed in, or its sign-in expired"),
            "Sign in again on the computer, then reply to go on",
        ),
        "network" => (
            "the engine's service cannot be reached over the network".into(),
            "Check the computer's network and proxy, then reply to go on",
        ),
        "cut" => ("the member did not start, or was cut off midway".into(), "Reply to go on"),
        _ => (
            "the engine failed in a way Quattro does not recognize".into(),
            "Reply to try again; if it stops again, open this post on the computer and press Details",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stopped_post_is_told_in_the_boss_s_words() {
        let zh = |error| stopped(Words { english: false }, error);
        assert_eq!(
            zh(Some("API Error: Connection dropped (ECONNRESET). Check the proxy")),
            "停下了：网络断了，连不上引擎的服务。看看电脑的网络和代理，通了再回一句就继续。"
        );
        assert!(zh(Some("Antigravity: Authentication required")).starts_with("停下了：Antigravity 没登录"));
        assert!(zh(Some("Codex is not installed")).starts_with("停下了：电脑上没找到 Codex。"));
        assert!(zh(Some("You've hit your weekly limit")).contains("额度已用完"));
        assert!(
            zh(Some("API Error: 429 temporarily limiting requests (not your usage limit)")).contains("服务出了问题")
        );
        assert!(zh(Some("spawn EPERM")).contains("没认出是哪一种"));
        assert_eq!(zh(None), "停下了：没人知道怎么接着做。您回一句就继续。");
    }

    #[test]
    fn every_kind_has_words_of_its_own() {
        // (one that is only in trouble.json would be told as unknown)
        for (kind, _) in &PATTERNS.kinds {
            let source = include_str!("trouble.rs");
            assert_eq!(source.matches(&format!("\"{kind}\" =>")).count(), 2, "{kind}");
        }
    }
}
