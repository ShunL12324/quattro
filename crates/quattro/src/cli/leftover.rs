//! Leftover tracking and cleanup commands (`leftover`).

use anyhow::Result;
use serde_json::{Value, json};

use crate::model::{BOSS, Member};
use crate::runtime::leftovers::{Leftovers, describe_item, describe_proc};

use super::args::LeftoverCmd;
use super::client::{Ctx, urlencode};

pub(super) fn leftover(ctx: &Ctx, cmd: Option<LeftoverCmd>, member: Option<String>) -> Result<()> {
    let c = &ctx.client;
    let act = |id: &str, action: &str, why: &str| -> Result<()> {
        let v: Value = c.json(
            "POST",
            &ctx.path(&format!("/leftovers/{}/{action}", urlencode(id))),
            Some(json!({ "by": ctx.me, "why": why })),
        )?;
        println!("{}", v["done"].as_str().unwrap_or_default());
        Ok(())
    };
    match cmd {
        Some(LeftoverCmd::Add { what, place, undo, card }) => {
            let body = json!({ "by": ctx.me, "what": what, "where": place, "undo": undo, "card": card });
            let item: crate::runtime::leftovers::Item = c.json("POST", &ctx.path("/leftovers"), Some(body))?;
            println!("registered {}: {}", item.id, describe_item(&item));
        }
        Some(LeftoverCmd::Keep { id, why }) => act(&id, "keep", &why.join(" "))?,
        Some(LeftoverCmd::Clear { id }) => act(&id, "clear", "")?,
        Some(LeftoverCmd::Stop { id }) => act(&id, "stop", "")?,
        None => {
            // a member sees its own; the lead and the boss everyone's
            let lead = ctx.me != BOSS
                && c.json::<Vec<Member>>("GET", &ctx.path("/members"), None)?
                    .iter()
                    .any(|m| m.name == ctx.me && m.is_lead);
            let who = member.or_else(|| (ctx.me != BOSS && !lead).then(|| ctx.me.clone()));
            let q = who.as_deref().map(|m| format!("?member={}", urlencode(m))).unwrap_or_default();
            let list: Vec<Leftovers> = c.json("GET", &ctx.path(&format!("/leftovers{q}")), None)?;
            if list.is_empty() {
                println!("nothing left behind");
            }
            for l in &list {
                println!("## {}", l.member);
                for p in &l.processes {
                    let keep = p.keep.as_deref().map(|k| format!("  [kept: {k}]")).unwrap_or_default();
                    println!("- p{} {} · {}{keep}", p.pid, describe_proc(p), p.cmd);
                }
                for i in &l.items {
                    let card = i.card.map(|c| format!(" · #card-{c}")).unwrap_or_default();
                    let keep = i.keep.as_deref().map(|k| format!("  [kept: {k}]")).unwrap_or_default();
                    println!("- {} {}{card}{keep}", i.id, describe_item(i));
                }
                if let Some(t) = &l.temp {
                    println!("- temp folder: {} files, {} KB · {}", t.files, t.bytes.div_ceil(1024), t.path);
                }
            }
            if !list.is_empty() {
                println!(
                    "\n`quattro leftover stop p<PID>` · `clear ID` (removed) · `keep ID|p<PID> \"why\"` (still needed)"
                );
            }
        }
    }
    Ok(())
}
