//! Task board, card, plan, merge and worktree commands (`board`, `card`, `plan`, `merge`, `worktree`).

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use crate::kept::Kept;
use crate::model::Card;
use crate::prompts::{card_head, format_card, not_finished, not_linked, waits};
use crate::tasks::CardStatus;

use super::args::{CardCmd, card_id};
use super::client::Ctx;
use super::input::{check_text, piped_input, text_arg};
use super::threads::say_beside;

pub(super) fn board(ctx: &Ctx, all: bool) -> Result<()> {
    let cards: Vec<Card> = ctx.client.json("GET", &ctx.path("/cards"), None)?;
    for status in CardStatus::ALL {
        if status == CardStatus::Done && !all {
            let n = cards.iter().filter(|c| c.status == CardStatus::Done).count();
            let dropped = cards.iter().filter(|c| c.dropped.is_some()).count();
            if n > 0 {
                let also = if dropped > 0 { format!(", {dropped} dropped") } else { String::new() };
                println!("\n## done\n({} cards{also}; --all shows them)", n - dropped);
            }
            continue;
        }
        println!("\n## {status}");
        // subtasks are listed under their parent, whatever their own stage
        for card in cards.iter().filter(|c| c.status == status && c.parent.is_none()) {
            println!("- {}", format_card(card, &cards));
            for child in cards.iter().filter(|k| k.parent == Some(card.id)) {
                println!("  - {}{}", card_head(child), waits(child));
            }
        }
    }
    Ok(())
}

#[expect(clippy::too_many_lines, reason = "one exhaustive match maps each card subcommand to its request and output")]
pub(super) fn card(ctx: &Ctx, cmd: CardCmd) -> Result<()> {
    let c = &ctx.client;
    let patch = |id: i64, mut body: Value| -> Result<Card> {
        body["by"] = json!(ctx.me);
        c.json("PATCH", &ctx.path(&format!("/cards/{id}")), Some(body))
    };
    let all = || -> Result<Vec<Card>> { c.json("GET", &ctx.path("/cards"), None) };
    let added = matches!(cmd, CardCmd::Add { .. });
    let card: Card = match cmd {
        CardCmd::Add { title, to, body, parent, after } => c.json(
            "POST",
            &ctx.path("/cards"),
            Some(
                json!({ "by": ctx.me, "title": title, "body": body, "assignee": to, "parent": parent, "after": after }),
            ),
        )?,
        CardCmd::Show { id } => {
            let cards = all()?;
            let card = cards.iter().find(|x| x.id == id).with_context(|| format!("no card #{id}"))?;
            println!("{}\ncreated by {} · updated {}", format_card(card, &cards), card.created_by, card.updated_at);
            // the cards around it, each in one line
            let list = |label: &str, ids: &[i64]| {
                if !ids.is_empty() {
                    println!("{label}:");
                    for x in cards.iter().filter(|x| ids.contains(&x.id)) {
                        println!("  - {}{}", card_head(x), waits(x));
                    }
                }
            };
            list("subtask of", &card.parent.into_iter().collect::<Vec<_>>());
            list("subtasks", &card.children);
            list("waits on", &card.after);
            for l in not_finished(card, &cards) {
                println!("{l}");
            }
            list("waited on by", &card.unblocks);
            if !card.checkpoints.is_empty() {
                println!("checkpoints:\n  {}", crate::tasks::checkpoints::numbered(&card.checkpoints).join("\n  "));
            }
            if let Some(r) = &card.result {
                println!("result (#{} from {}): {}", r.message, r.by, r.text);
            }
            println!("\n{}", card.body);
            let kept: Option<Kept> = c.json("GET", &ctx.path(&format!("/cards/{id}/kept")), None).unwrap_or_default();
            if let Some(k) = kept {
                println!("\n{}\n{}", crate::kept::head(&k), k.text);
            }
            let facts = ctx.path(&format!("/cards/{id}/facts"));
            let proofs: Vec<crate::facts::Proof> = c.json("GET", &facts, None).unwrap_or_default();
            if let Some(p) = proofs.first() {
                println!("\n{}", p.in_full());
            }
            return Ok(());
        }
        CardCmd::Move { id, status, force } => {
            let status = CardStatus::from(status);
            let left = match status {
                CardStatus::Done => before_closing(ctx, Some(id), &format!("#card-{id}"), force)?,
                _ => vec![],
            };
            let card = patch(id, json!({ "status": status }))?;
            say_left(&left);
            if card.status == CardStatus::Done && card.assignee.as_deref() == Some(&ctx.me) && card.created_by != ctx.me
            {
                println!("{} gave you this card and is not told that it is closed", card.created_by);
            }
            if card.status == CardStatus::Doing {
                for l in not_finished(&card, &all()?) {
                    println!("{l}");
                }
            }
            card
        }
        CardCmd::Drop { id, reason } => {
            let left = before_closing(ctx, Some(id), &format!("#card-{id}"), true)?;
            let card = patch(id, json!({ "dropped": reason.join(" ") }))?;
            say_left(&left);
            card
        }
        CardCmd::Flag { id, flag, off } => {
            let card: Card = c.json("GET", &ctx.path(&format!("/cards/{id}")), None)?;
            let mut flags: Vec<String> = card.flags.into_iter().filter(|f| *f != flag).collect();
            if !off {
                flags.push(flag);
            }
            patch(id, json!({ "flags": flags }))?
        }
        CardCmd::Assign { id, name, not_tried } => patch(id, json!({ "assignee": name, "not_tried": not_tried }))?,
        CardCmd::Edit { id, title, body, parent } => {
            if title.is_none() && body.is_none() && parent.is_none() {
                bail!("nothing to change: pass --title, --body and/or --parent");
            }
            // "" (no parent) is 0 to the daemon
            let parent = parent.map(|p| if p.trim().is_empty() { Ok(0) } else { card_id(&p) }).transpose();
            let parent = parent.map_err(|e| anyhow::anyhow!(e))?;
            patch(id, json!({ "title": title, "body": body, "parent": parent }))?
        }
        CardCmd::Link { id, after } => patch(id, json!({ "link": after }))?,
        CardCmd::Unlink { id, after } => patch(id, json!({ "unlink": after }))?,
    };
    let all = all()?;
    println!("{}", format_card(&card, &all));
    if added {
        // (the thread's own list has it with its links)
        if let Some(hint) = all.iter().find(|x| x.id == card.id).and_then(|x| not_linked(x, &all)) {
            println!("{hint}");
        }
        say_beside(c, &ctx.path("/beside"));
    }
    Ok(())
}

pub(super) fn plan(ctx: &Ctx, file: Option<PathBuf>) -> Result<()> {
    let text = match file {
        Some(f) if f.as_os_str() != "-" => Some(text_arg(Some(f), vec![])?),
        Some(_) => Some(text_arg(None, vec![])?),
        // (a pipe that brings nothing is how an agent's shell runs any command)
        None => piped_input().ok().map(std::io::read_to_string).transpose()?.filter(|t| !t.trim().is_empty()),
    };
    let v: Value = match text {
        Some(text) => {
            check_text(&text)?;
            ctx.client.json("POST", &ctx.path("/plan"), Some(json!({ "by": ctx.me, "text": text })))?
        }
        None => ctx.client.json("GET", &ctx.path("/plan"), None)?,
    };
    print!("{}", v["text"].as_str().unwrap_or_default());
    Ok(())
}

pub(super) fn merge(ctx: &Ctx, id: i64, branch: Option<String>, repo: Option<String>) -> Result<()> {
    let report: String = ctx.client.json(
        "POST",
        &ctx.path(&format!("/cards/{id}/merge")),
        Some(json!({
            "by": ctx.me, "branch": branch, "repo": repo
        })),
    )?;
    println!("{report}");
    Ok(())
}

pub(super) fn worktree(ctx: &Ctx, id: i64, slug: Option<String>, repo: Option<String>) -> Result<()> {
    let made: String = ctx.client.json(
        "POST",
        &ctx.path(&format!("/cards/{id}/worktree")),
        Some(json!({ "by": ctx.me, "slug": slug, "repo": repo })),
    )?;
    println!("{made}");
    Ok(())
}

/// Before something is closed: what of its work is not merged or not committed. That stops it once;
/// `force` says it is known. What is no reason to stop is returned, to be said afterwards.
pub(super) fn before_closing(ctx: &Ctx, card: Option<i64>, what: &str, force: bool) -> Result<Vec<String>> {
    let query = card.map(|c| format!("?card={c}")).unwrap_or_default();
    // (not knowing is no reason to stop)
    let left: crate::facts::Left =
        ctx.client.json("GET", &ctx.path(&format!("/left{query}")), None).unwrap_or_default();
    if left.unfinished && !force {
        bail!(
            "{what} is not closed yet, because work is left:\n  - {}\nCommit and merge it (`quattro merge CARD`), or, if \
             it is meant to stay like this, run the same command with --force.",
            left.lines.join("\n  - ")
        );
    }
    Ok(left.lines)
}

pub(super) fn say_left(lines: &[String]) {
    for l in lines {
        println!("left as it is: {l}");
    }
}
