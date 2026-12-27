//! Local HTTP client, daemon discovery and caller identity for the `quattro` CLI.

use anyhow::{Result, bail};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::model::{BOSS, Group, Member};

use super::args::DEFAULT_PORT;

/// Whether a quattro daemon answers at a local URL (its open `/api/health`, asked without the
/// token, which goes only to a daemon).
fn daemon_at(url: &str) -> bool {
    let agent: ureq::Agent =
        ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(2))).build().into();
    agent
        .get(format!("{url}/api/health"))
        .call()
        .ok()
        .and_then(|mut r| r.body_mut().read_json::<Value>().ok())
        .is_some_and(|h| h["ok"] == true)
}

/// The address a member was given, unless no daemon answers there any more: a session started
/// before its daemon moved (a new one could not have the port) then reaches the daemon of its home
/// where that one wrote it is now. A daemon answering at the given address is always kept (a test
/// daemon given by its URL is never swapped for the home's).
fn given_or_moved(given: String, published: Option<u16>, daemon_at: impl Fn(&str) -> bool) -> String {
    if daemon_at(&given) {
        return given;
    }
    match published.map(|p| format!("http://127.0.0.1:{p}")) {
        Some(now) if now != given.trim_end_matches('/') && daemon_at(&now) => now,
        _ => given,
    }
}

pub(super) struct Client {
    base: String,
    agent: ureq::Agent,
    /// `Bearer <token>` (crate::daemon::auth): $QUATTRO_TOKEN (agents), else the daemon's token file
    auth: String,
}

impl Client {
    pub(super) fn new() -> Self {
        // members are given the address; else the port asked for, the one the daemon wrote
        // (it may not have had the usual one: crate::daemon::address), the usual one
        let published = || crate::home().ok().and_then(|h| crate::daemon::address::published(&h));
        let base = match std::env::var("QUATTRO_URL") {
            Ok(url) => given_or_moved(url, published(), daemon_at),
            Err(_) => {
                let port = std::env::var("QUATTRO_PORT").ok().and_then(|p| p.parse().ok()).or_else(published);
                format!("http://127.0.0.1:{}", port.unwrap_or(DEFAULT_PORT))
            }
        };
        // a daemon that takes no connection, or sends nothing for this long, is not waited on
        // for good (a command may take minutes: a merge; nothing coming at all is a hang)
        let stuck = Some(std::time::Duration::from_secs(10 * 60));
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_connect(Some(std::time::Duration::from_secs(10)))
            .timeout_per_read(stuck)
            .timeout_per_write(stuck)
            .build()
            .into();
        let token = std::env::var(crate::daemon::auth::ENV)
            .ok()
            .filter(|t| !t.is_empty())
            .or_else(|| crate::home().ok().and_then(|h| crate::daemon::auth::read(&h)))
            .unwrap_or_default();
        Self { base, agent, auth: format!("Bearer {token}") }
    }

    pub(super) fn send(&self, method: &str, path: &str, body: Option<Value>) -> Result<String> {
        let url = format!("{}{path}", self.base);
        let res = match (method, body) {
            ("GET", _) => self.agent.get(&url).header("authorization", &self.auth).call(),
            ("DELETE", _) => self.agent.delete(&url).header("authorization", &self.auth).call(),
            ("POST", b) => self.agent.post(&url).header("authorization", &self.auth).send_json(b.unwrap_or(json!({}))),
            ("PATCH", b) => {
                self.agent.patch(&url).header("authorization", &self.auth).send_json(b.unwrap_or(json!({})))
            }
            _ => unreachable!(),
        };
        let mut res = res.map_err(|e| anyhow::anyhow!("cannot reach the quattro daemon at {}: {e}", self.base))?;
        let status = res.status();
        // (ureq stops at 10 MiB by default; a page of messages is up to crate::app::READ_BYTES of
        // text, which JSON escaping can make several times larger)
        let text = res.body_mut().with_config().limit(64 << 20).read_to_string()?;
        if !status.is_success() {
            let msg = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v["error"].as_str().map(String::from))
                .unwrap_or(text);
            bail!("{msg}");
        }
        Ok(text)
    }

    pub(super) fn json<T: DeserializeOwned>(&self, method: &str, path: &str, body: Option<Value>) -> Result<T> {
        Ok(serde_json::from_str(&self.send(method, path, body)?)?)
    }

    /// Posts raw bytes (an attachment).
    pub(super) fn upload(&self, path: &str, body: impl ureq::AsSendBody) -> Result<Value> {
        let url = format!("{}{path}", self.base);
        let mut res = self
            .agent
            .post(&url)
            .header("content-type", "application/octet-stream")
            .header("authorization", &self.auth)
            .send(body)
            .map_err(|e| anyhow::anyhow!("cannot reach the quattro daemon at {}: {e}", self.base))?;
        let status = res.status();
        let text = res.body_mut().read_to_string()?;
        if !status.is_success() {
            let msg = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v["error"].as_str().map(String::from))
                .unwrap_or(text);
            bail!("{msg}");
        }
        Ok(serde_json::from_str(&text)?)
    }
}

/// Who the caller is and which group it acts in.
/// The environment variable that shows the CLI runs inside an AI agent's session (Claude Code,
/// Codex, Antigravity), if one does.
pub(super) fn agent_session() -> Option<String> {
    std::env::vars_os().filter_map(|(k, _)| k.into_string().ok()).find(|k| {
        k == "CLAUDECODE" || k.starts_with("CODEX_") || k.starts_with("AGY_") || k.starts_with("ANTIGRAVITY_")
    })
}

/// Who the CLI acts as: `$QUATTRO_MEMBER`, else the boss. An agent's session never becomes the
/// boss by accident: members are given their name, so one without it (a session that lost its
/// environment) is refused unless `QUATTRO_MEMBER=boss` asks for the boss on purpose.
fn identity(member: Option<String>, agent: Option<String>) -> Result<String> {
    match (member.filter(|m| !m.is_empty()), agent) {
        (Some(m), _) => Ok(m),
        (None, None) => Ok(BOSS.into()),
        (None, Some(var)) => bail!(
            "QUATTRO_MEMBER is not set, and this runs in an agent's session ({var} is set): not acting as the boss. \
             Members get QUATTRO_MEMBER from Quattro; set QUATTRO_MEMBER=<your name>, or QUATTRO_MEMBER=boss to act as the boss on purpose"
        ),
    }
}

pub(super) struct Ctx {
    pub(super) client: Client,
    pub(super) me: String,
    pub(super) group: String,
}

impl Ctx {
    pub(super) fn new(group: Option<String>) -> Result<Self> {
        let client = Client::new();
        let me = identity(std::env::var("QUATTRO_MEMBER").ok(), agent_session())?;
        let group = match group.or_else(|| std::env::var("QUATTRO_GROUP").ok()) {
            Some(g) => g,
            None => {
                let groups: Vec<Group> = client.json("GET", "/api/groups", None)?;
                match groups.as_slice() {
                    [only] => only.id.to_string(),
                    [] => bail!("there are no groups yet; create one with `quattro group create`"),
                    _ => bail!("several groups exist; pick one with --group"),
                }
            }
        };
        let mut ctx = Self { client, me, group };
        // a member renamed during its turn still has the earlier name in its environment
        if ctx.me != BOSS
            && let Ok(m) =
                ctx.client.json::<Member>("GET", &ctx.path(&format!("/members/{}", urlencode(&ctx.me))), None)
        {
            ctx.me = m.name;
        }
        Ok(ctx)
    }

    pub(super) fn path(&self, rest: &str) -> String {
        format!("/api/groups/{}{rest}", urlencode(&self.group))
    }
}

pub(super) fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{BOSS, given_or_moved, identity};

    #[test]
    fn an_agent_session_never_acts_as_the_boss_by_accident() {
        let some = |s: &str| Some(s.to_string());
        // a member is who its environment says
        assert_eq!(identity(some("kai"), some("CLAUDECODE")).unwrap(), "kai");
        // a person's terminal without a member name: the boss
        assert_eq!(identity(None, None).unwrap(), BOSS);
        // an agent's session that lost its name: refused, naming why
        let e = identity(None, some("CLAUDECODE")).unwrap_err().to_string();
        assert!(e.contains("CLAUDECODE") && e.contains("QUATTRO_MEMBER=boss"));
        assert!(identity(some(""), some("CODEX_THREAD_ID")).is_err());
        // asked for on purpose
        assert_eq!(identity(some("boss"), some("CLAUDECODE")).unwrap(), BOSS);
    }

    #[test]
    fn a_moved_daemon_is_followed_only_when_the_given_one_is_gone() {
        let given = "http://127.0.0.1:47921".to_string();
        let at = |up: &'static [&'static str]| move |u: &str| up.contains(&u);
        // the given address answers (a test daemon by its URL): kept, the home's is not asked
        assert_eq!(
            given_or_moved(given.clone(), Some(47821), at(&["http://127.0.0.1:47921", "http://127.0.0.1:47821"])),
            given
        );
        // gone (refused, or a squatter that never answers): the home's daemon where it is now
        assert_eq!(
            given_or_moved(given.clone(), Some(56360), at(&["http://127.0.0.1:56360"])),
            "http://127.0.0.1:56360"
        );
        // nothing answers anywhere, or nothing written: the given one (its error is the one shown)
        assert_eq!(given_or_moved(given.clone(), Some(56360), at(&[])), given);
        assert_eq!(given_or_moved(given.clone(), None, at(&[])), given);
    }
}
