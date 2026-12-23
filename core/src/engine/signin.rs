//! Keys from the user's terminal are billed by use, a subscription is not: they are given to Claude and
//! Codex only when these are not signed in themselves. Each is asked without the keys. When that cannot
//! be found out, the keys are left out: a run that fails costs less than one billed by mistake.

use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::Mutex;
use tokio::time::Instant;

use super::codex;
use super::path::{self, UserEnv};

/// Billed by use, and where such a key belongs. (`CLAUDE_CODE_OAUTH_TOKEN` is a subscription's.)
const CLAUDE: &[&str] = &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"];
/// In the order they are taken.
const CODEX: &[&str] = &["CODEX_API_KEY", "OPENAI_API_KEY"];
const CODEX_URL: &str = "OPENAI_BASE_URL";

const FRESH: Duration = Duration::from_secs(10);
const ANSWER: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq)]
enum SignIn {
    Own,
    None,
    /// The user's config names a provider that needs no sign-in here.
    Provider,
    Unknown,
}

pub(super) async fn settle(program: &str, env: UserEnv) -> UserEnv {
    static OF_CLAUDE: Mutex<Option<(Instant, SignIn)>> = Mutex::const_new(None);
    static OF_CODEX: Mutex<Option<(Instant, SignIn)>> = Mutex::const_new(None);
    let shell = |k: &str| env.vars.iter().any(|(n, _)| *n == k);
    let (cache, keys) = match program {
        // (the core's own environment may be a terminal's too)
        "claude"
            if CLAUDE[..2].iter().any(|k| shell(k) || std::env::var_os(k).is_some_and(|v| !v.is_empty()))
                && !super::claude_config::user_chooses_provider() =>
        {
            (&OF_CLAUDE, CLAUDE)
        }
        "codex" if CODEX.iter().any(|k| shell(k)) => (&OF_CODEX, CODEX),
        _ => return env,
    };
    let mut kept = cache.lock().await;
    let found = match *kept {
        Some((at, found)) if at.elapsed() < FRESH => found,
        _ => {
            let look = tokio::time::timeout(ANSWER, look(program, &env, keys)).await;
            let found = look.context("no answer in time").and_then(|r| r).unwrap_or_else(|e| {
                crate::log(&format!("{program}: is it signed in? {e:#}; the terminal's keys are left out"));
                SignIn::Unknown
            });
            *kept = Some((Instant::now(), found));
            found
        }
    };
    drop(kept);
    with(program, env, found)
}

fn with(program: &str, mut env: UserEnv, found: SignIn) -> UserEnv {
    match (program, found) {
        ("claude", SignIn::Own | SignIn::Unknown) => {
            env.vars.retain(|(k, _)| !CLAUDE.contains(k));
            env.without = CLAUDE;
        }
        ("codex", SignIn::Own | SignIn::Unknown) => env.vars.retain(|(k, _)| !CODEX.contains(k) && *k != CODEX_URL),
        ("codex", SignIn::None) => env.args = codex_provider(&env),
        _ => {}
    }
    env
}

/// `codex app-server` takes no key from its environment by itself, only for a provider that names the
/// variable. (Signing in with the key would write it to a file.)
fn codex_provider(env: &UserEnv) -> Vec<String> {
    let var = |k: &str| env.vars.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string_lossy());
    let Some(key) = CODEX.iter().find(|k| var(k).is_some()) else { return vec![] };
    let url = var(CODEX_URL).unwrap_or("https://api.openai.com/v1".into());
    // (a JSON string is a TOML string)
    let provider = format!(r#"{{name="OpenAI",base_url={},env_key="{key}",wire_api="responses"}}"#, json!(url));
    let provider = format!("model_providers.quattro_terminal_key={provider}");
    ["-c", r#"model_provider="quattro_terminal_key""#, "-c", &provider].map(String::from).to_vec()
}

async fn look(program: &str, env: &UserEnv, keys: &[&str]) -> Result<SignIn> {
    let exe = path::working(program, &env.path).await.context("not installed")?;
    let mut cmd = Command::new(exe);
    cmd.env("PATH", &env.path).envs(env.vars.iter().map(|(k, v)| (k, v)));
    for k in keys {
        cmd.env_remove(k);
    }
    for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("QUATTRO_")) {
        cmd.env_remove(k);
    }
    cmd.current_dir(std::env::temp_dir()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    if program == "claude" {
        let out = cmd.args(["auth", "status", "--json"]).output().await?;
        return claude_says(&serde_json::from_slice(&out.stdout)?);
    }
    let mut child = cmd.arg("app-server").spawn()?;
    let mut input = child.stdin.take().context("no stdin")?;
    for ask in [
        json!({"id":1,"method":"initialize","params":codex::hello()}),
        json!({"method":"initialized"}),
        json!({"id":2,"method":"account/read","params":{"refreshToken":false}}),
    ] {
        input.write_all(format!("{ask}\n").as_bytes()).await?;
    }
    input.flush().await?;
    let mut lines = BufReader::new(child.stdout.take().context("no stdout")?).lines();
    while let Some(line) = lines.next_line().await? {
        if let Ok(v) = serde_json::from_str::<Value>(&line)
            && v["id"] == 2
        {
            return codex_says(&v["result"]);
        }
    }
    bail!("it ended without an answer")
}

fn claude_says(auth: &Value) -> Result<SignIn> {
    Ok(match auth["loggedIn"].as_bool().context("no sign-in state")? {
        false => SignIn::None,
        true if auth["authMethod"] == "third_party" => SignIn::Provider,
        true => SignIn::Own,
    })
}

fn codex_says(account: &Value) -> Result<SignIn> {
    Ok(match account["requiresOpenaiAuth"].as_bool().context("no sign-in state")? {
        false => SignIn::Provider,
        true if account["account"].is_null() => SignIn::None,
        true => SignIn::Own,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(vars: &[&'static str]) -> UserEnv {
        UserEnv { vars: vars.iter().map(|k| (*k, "x".into())).collect(), ..Default::default() }
    }
    fn names(env: &UserEnv) -> Vec<&'static str> {
        env.vars.iter().map(|(k, _)| *k).collect()
    }

    #[test]
    fn a_subscription_is_not_swapped_for_the_terminals_key() {
        let all = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "HTTPS_PROXY"];
        for found in [SignIn::Own, SignIn::Unknown] {
            let claude = with("claude", env(&all), found);
            assert_eq!(names(&claude), ["CLAUDE_CODE_OAUTH_TOKEN", "HTTPS_PROXY"]);
            assert_eq!(claude.without, CLAUDE);
            let codex = with("codex", env(&["OPENAI_API_KEY", "OPENAI_BASE_URL", "HTTPS_PROXY"]), found);
            assert_eq!((names(&codex), codex.args.len()), (vec!["HTTPS_PROXY"], 0));
        }
        let claude = with("claude", env(&all), SignIn::None);
        assert_eq!((names(&claude), claude.without.len()), (all.to_vec(), 0));
    }

    #[test]
    fn codex_without_a_sign_in_takes_the_key_by_its_name() {
        let codex = with("codex", env(&["OPENAI_API_KEY", "HTTPS_PROXY"]), SignIn::None);
        assert_eq!(names(&codex), ["OPENAI_API_KEY", "HTTPS_PROXY"]);
        assert!(codex.args[3].contains(r#"base_url="https://api.openai.com/v1",env_key="OPENAI_API_KEY""#));
        let own = with("codex", env(&["OPENAI_API_KEY"]), SignIn::Provider);
        assert_eq!((names(&own), own.args.len()), (vec!["OPENAI_API_KEY"], 0));
    }

    #[test]
    fn what_the_engines_say() {
        let claude = |v| claude_says(&v).ok();
        assert_eq!(claude(json!({"loggedIn":true,"authMethod":"claude.ai"})), Some(SignIn::Own));
        assert_eq!(claude(json!({"loggedIn":true,"authMethod":"third_party"})), Some(SignIn::Provider));
        assert_eq!(claude(json!({"loggedIn":false,"authMethod":"none"})), Some(SignIn::None));
        assert_eq!(claude(json!({})), None);
        let codex = |v| codex_says(&v).ok();
        assert_eq!(codex(json!({"account":{"type":"chatgpt"},"requiresOpenaiAuth":true})), Some(SignIn::Own));
        assert_eq!(codex(json!({"account":null,"requiresOpenaiAuth":true})), Some(SignIn::None));
        assert_eq!(codex(json!({"account":null,"requiresOpenaiAuth":false})), Some(SignIn::Provider));
        assert_eq!(codex(Value::Null), None);
    }

    /// `cargo test -p quattro-core --lib signed_in_here -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "asks the installed Claude and Codex"]
    async fn signed_in_here() {
        let path = std::env::var_os("PATH").unwrap();
        for (program, keys) in [("claude", CLAUDE), ("codex", CODEX)] {
            let env = UserEnv { path: path.clone(), ..Default::default() };
            println!("{program}: {:?}", look(program, &env, keys).await.unwrap());
        }
    }
}
