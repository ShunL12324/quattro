//! Team status and member lifecycle commands (`team`, `now`, `recruit`, `rejoin`, `dismiss`, `configure`, `stop`, `retry`, `reload`).

use anyhow::{Context, Result};
use serde_json::{Value, json};

use crate::model::{BOSS, FormerMember, Member};
use crate::work::prompts::{format_team_with, short_count};

use super::args::MemberArgs;
use super::client::{Ctx, urlencode};
use super::wake::{short_time, wake_line};

pub(super) fn team(ctx: &Ctx, former: bool) -> Result<()> {
    let c = &ctx.client;
    if former {
        let former: Vec<FormerMember> = c.json("GET", &ctx.path("/former"), None)?;
        if former.is_empty() {
            println!("no former members");
        }
        for f in &former {
            let m = &f.member;
            let model = m.model.as_deref().map(|x| format!(" · {x}")).unwrap_or_default();
            let when = f.removed_at.as_deref().map(|t| format!(" · dismissed {}", short_time(t))).unwrap_or_default();
            let by = f.removed_by.as_deref().map(|b| format!(" by {b}")).unwrap_or_default();
            let last = f.last_run_at.as_deref().map(|t| format!(" · last turn {}", short_time(t))).unwrap_or_default();
            let memory = if f.memory { "comes back with its memory" } else { "would start fresh" };
            println!("- {} ({}{model}): {}{when}{by}{last} · {memory}", crate::work::prompts::who(m), m.engine, m.role);
        }
        if !former.is_empty() {
            println!(
                "
`quattro rejoin NAME` brings one back."
            );
        }
        return Ok(());
    }
    let list: Vec<Value> = c.json("GET", &ctx.path("/members"), None)?;
    let team: Vec<Member> = list.iter().map(|v| serde_json::from_value(v.clone())).collect::<Result<_, _>>()?;
    let usage = |m: &Member| list.iter().find(|v| v["id"] == m.id).map(|v| v["usage"].clone()).unwrap_or_default();
    print!("{}", format_team_with(&team, |m| team_usage(&usage(m))));
    let paused = crate::home().map(|h| crate::daemon::pause::paused_in(&h)).unwrap_or_default();
    if team.first().is_some_and(|m| paused.contains(&m.group_id.to_string())) {
        println!("  paused by the boss: nobody is woken; messages and wake-ups wait until the boss goes on");
    }
    let wakes: Vec<Value> = c.json("GET", &ctx.path("/wakeups"), None).unwrap_or_default();
    for w in &wakes {
        println!("  wake-up {}", wake_line(w));
    }
    Ok(())
}

pub(super) fn now(ctx: &Ctx) -> Result<()> {
    // (outside a member's turn: as the lead sees it)
    let me = if ctx.me == BOSS {
        let team: Vec<Member> = ctx.client.json("GET", &ctx.path("/members"), None)?;
        team.into_iter().find(|m| m.is_lead).context("this project has no lead")?.name
    } else {
        ctx.me.clone()
    };
    let v: Value = ctx.client.json("GET", &ctx.path(&format!("/now?member={}", urlencode(&me))), None)?;
    print!("{}", v["text"].as_str().unwrap_or_default());
    Ok(())
}

pub(super) fn recruit(ctx: &Ctx, name: Option<String>, cfg: MemberArgs) -> Result<()> {
    let mut body = cfg.json();
    body["name"] = json!(name.unwrap_or_default());
    body["by"] = json!(ctx.me);
    let m: Member = ctx.client.json("POST", &ctx.path("/members"), Some(body))?;
    println!("{} joined ({}): {}", crate::work::prompts::who(&m), m.engine, m.role);
    name_note(ctx, &m.name);
    if m.title.is_empty() {
        println!("it has no title: `quattro configure {} --title \"ONE OR TWO WORDS\"`", m.name);
    }
    Ok(())
}

pub(super) fn rejoin(ctx: &Ctx, name: String) -> Result<()> {
    // the most recently dismissed one of that name
    let former: Vec<FormerMember> = ctx.client.json("GET", &ctx.path("/former"), None)?;
    let f = former
        .iter()
        .find(|f| f.member.name == name)
        .with_context(|| format!("no former member named {name} (`quattro team --former` lists them)"))?;
    let body = json!({ "by": ctx.me });
    let m: Member = ctx.client.json("POST", &ctx.path(&format!("/former/{}/rejoin", f.member.id)), Some(body))?;
    let memory = if m.session_id.is_some() { "with its memory" } else { "starting fresh" };
    println!("{} is back ({}): {} · {memory}", m.name, m.engine, m.role);
    Ok(())
}

pub(super) fn dismiss(ctx: &Ctx, name: String) -> Result<()> {
    ctx.client.send("DELETE", &ctx.path(&format!("/members/{name}?by={}", urlencode(&ctx.me))), None)?;
    println!("{name} left the group");
    Ok(())
}

pub(super) fn configure(ctx: &Ctx, name: String, rename: Option<String>, cfg: MemberArgs) -> Result<()> {
    let mut body = cfg.json();
    body["by"] = json!(ctx.me);
    body["name"] = json!(rename);
    let m: Member = ctx.client.json("PATCH", &ctx.path(&format!("/members/{name}")), Some(body))?;
    if rename.is_some() {
        name_note(ctx, &m.name);
    }
    println!("{}: {} {} — {}", crate::work::prompts::who(&m), m.engine, m.model.unwrap_or_default(), m.role);
    Ok(())
}

pub(super) fn stop(ctx: &Ctx, name: String) -> Result<()> {
    ctx.client.send("POST", &ctx.path(&format!("/members/{name}/stop?by={}", urlencode(&ctx.me))), None)?;
    println!("asked {name} to stop");
    Ok(())
}

pub(super) fn retry(ctx: &Ctx, name: String) -> Result<()> {
    ctx.client.send("POST", &ctx.path(&format!("/members/{name}/retry")), None)?;
    println!("{name} will run its pending messages again");
    Ok(())
}

pub(super) fn reload(ctx: &Ctx, name: Option<String>) -> Result<()> {
    let body = json!({ "by": ctx.me, "member": name });
    let m: Value = serde_json::from_str(&ctx.client.send("POST", &ctx.path("/reload"), Some(body))?)?;
    let who = m["name"].as_str().unwrap_or_default();
    if who == ctx.me {
        println!("you reload once this turn ends, then you are woken to go on (conversation kept): end your turn now");
    } else {
        println!("{who} reloads its MCP servers and skills when its next turn starts (conversation kept)");
    }
    Ok(())
}

/// Says what speaks against a member's name (it is kept: whoever chose it decides).
fn name_note(ctx: &Ctx, name: &str) {
    let path = ctx.path(&format!("/names?like={0}&except={0}", urlencode(name)));
    let Ok(n) = ctx.client.json::<crate::names::Names>("GET", &path, None) else { return };
    let free = n.suggested.join(", ");
    if let Some(other) = n.alike {
        println!("note: {name} is easily taken for {other}; free names: {free}");
    } else if n.model {
        println!("note: {name} is the name of a model or product; free names: {free}");
    }
}

/// A member's usage in its `quattro team` line: the running turn's steps and tokens (inside the
/// state), its tokens today (after it). Nothing an engine did not report.
fn team_usage(u: &Value) -> (String, String) {
    let tokens = |v: &Value| serde_json::from_value::<crate::model::Usage>(v.clone()).ok().map(|t| t.total());
    let mut inside = String::new();
    if u["turn"].is_object() {
        inside.push_str(&format!(" · {} steps", u["turn"]["steps"].as_i64().unwrap_or(0)));
        if let Some(t) = tokens(&u["turn"]["tokens"]) {
            inside.push_str(&format!(" · {} tokens", short_count(t)));
        }
    }
    let after = tokens(&u["today"]).map(|t| format!(" · today {} tokens", short_count(t))).unwrap_or_default();
    (inside, after)
}

#[cfg(test)]
mod tests {
    use super::team_usage;

    #[test]
    fn a_team_line_shows_steps_and_tokens_only_when_reported() {
        let u = serde_json::json!({
            "turn": { "steps": 12, "tokens": { "input": 500, "cache_read": 80000, "cache_write": 4000, "output": 1200 } },
            "today": { "input": 1, "cache_read": 1_234_000, "cache_write": 0, "output": 0 },
        });
        assert_eq!(team_usage(&u), (" · 12 steps · 85.7k tokens".into(), " · today 1.2M tokens".into()));
        let agy = serde_json::json!({ "turn": { "steps": 3, "tokens": null }, "today": null });
        assert_eq!(team_usage(&agy), (" · 3 steps".into(), String::new()));
        assert_eq!(team_usage(&serde_json::json!({ "turn": null, "today": null })), (String::new(), String::new()));
    }
}
