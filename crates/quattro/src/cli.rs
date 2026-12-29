//! The `quattro` command line: agents (and the boss, from a terminal) talk
//! to the daemon through these commands. Identity comes from the
//! environment the daemon sets for agents; without it you act as the boss.

mod args;
mod cards;
mod chat;
mod client;
mod engines;
mod input;
mod leftover;
mod library;
mod team;
mod threads;
mod wake;

use anyhow::Result;
use serde_json::json;

use crate::model::{BOSS, Group};

use args::GroupCmd;
pub(crate) use args::{Cli, Cmd};
use client::{Client, Ctx, urlencode};

pub(crate) fn run(cli: Cli) -> Result<()> {
    if matches!(cli.cmd, Cmd::Group(GroupCmd::List)) {
        let groups: Vec<Group> = Client::new().json("GET", "/api/groups", None)?;
        for g in groups {
            println!("{}  {}  {}", g.id, g.name, g.cwd);
        }
        return Ok(());
    }
    if let Cmd::Group(GroupCmd::Create { name, cwd, lead }) = &cli.cmd {
        let g: Group = Client::new().json(
            "POST",
            "/api/groups",
            Some(json!({ "name": name, "cwd": cwd, "lead": lead.json() })),
        )?;
        println!("created group {} ({}) at {}", g.id, g.name, g.cwd);
        return Ok(());
    }

    // (no daemon, no group: anyone on this computer)
    if let Cmd::Heavy { cmd, again } = &cli.cmd {
        let home = crate::home()?;
        if cmd.is_empty() {
            println!("{}", crate::runtime::heavy::show(&home)?);
            return Ok(());
        }
        let var = |name: &str| std::env::var(name).unwrap_or_default();
        std::process::exit(crate::runtime::heavy::run(
            &home,
            &var("QUATTRO_GROUP"),
            &var("QUATTRO_MEMBER"),
            cmd,
            *again,
        )?);
    }

    // Model lists belong to an engine, not a group.
    if let Cmd::Models { engine, refresh } = &cli.cmd {
        return engines::models(engine, *refresh);
    }

    // So does its usage.
    if let Cmd::Usage { cmd } = &cli.cmd {
        return engines::usage(&Client::new(), cmd);
    }

    let ctx = Ctx::new(cli.group)?;
    match cli.cmd {
        Cmd::Say { file, attach, im, to, text } if !to.is_empty() => chat::say_relay(&ctx, file, attach, im, to, text),
        Cmd::Say { file, attach, im, to: _, text } => chat::say(&ctx, file, attach, im, text),
        Cmd::Ask { file, attach, im, options, recommend, card, text } => {
            chat::ask(&ctx, chat::Ask { file, attach, im, options, recommend, card, text })
        }
        Cmd::Done { said, card, not_tried } => chat::done(&ctx, said, card, not_tried),
        Cmd::Tick { points, off, add, card } => chat::tick(&ctx, points, off, add, card),
        Cmd::Question { said, card } => chat::question(&ctx, said, card),
        Cmd::Answer { message, said } => chat::answer(&ctx, message, said),
        Cmd::Problem { said, card } => chat::problem(&ctx, said, card),
        Cmd::Back { card, said } => chat::back(&ctx, card, said),
        Cmd::Note { own, said } => chat::note(&ctx, own, said),
        Cmd::Read { before, limit } => chat::read(&ctx, before, limit),
        Cmd::Groups => chat::groups(&ctx),
        Cmd::Team { former } => team::team(&ctx, former),
        Cmd::Now => team::now(&ctx),
        Cmd::Recruit { name, cfg } => team::recruit(&ctx, name, cfg),
        Cmd::Rejoin { name } => team::rejoin(&ctx, name),
        Cmd::Dismiss { name } => team::dismiss(&ctx, name),
        Cmd::Configure { name, rename, cfg } => team::configure(&ctx, name, rename, cfg),
        Cmd::Stop { name } => team::stop(&ctx, name),
        Cmd::Retry { name } => team::retry(&ctx, name),
        Cmd::Reload { name } => team::reload(&ctx, name),
        Cmd::Board { all } => cards::board(&ctx, all),
        Cmd::Card(cmd) => cards::card(&ctx, cmd),
        Cmd::Plan { file } => cards::plan(&ctx, file),
        Cmd::Merge(a) => cards::merge(&ctx, a.id, a.branch, a.repo),
        Cmd::Worktree(a) => cards::worktree(&ctx, a.id, a.slug, a.repo),
        Cmd::Thread { cmd } => threads::thread(&ctx, cmd),
        Cmd::Wake { after, at, repeat, target, when, watch, every, until, card, cancel, note, cmd } => wake::wake(
            &ctx,
            wake::Wake { after, at, repeat, target, when, watch, every, until, card, cancel, note, cmd },
        ),
        Cmd::Leftover { cmd, member } => leftover::leftover(&ctx, cmd, member),
        Cmd::Lib { cmd } => library::lib(&ctx, cmd),
        Cmd::Guide { topic: None } => {
            println!("Topics: board, worktree, recruit, usage. Run `quattro guide <topic>`.");
            Ok(())
        }
        Cmd::Guide { topic: Some(topic) } => {
            let member = if ctx.me == BOSS { String::new() } else { format!("?member={}", urlencode(&ctx.me)) };
            print!("{}", ctx.client.send("GET", &ctx.path(&format!("/guide/{topic}{member}")), None)?);
            Ok(())
        }
        Cmd::Whoami => {
            println!("{} in group {}", ctx.me, ctx.group);
            Ok(())
        }
        Cmd::Models { .. } | Cmd::Usage { .. } => unreachable!("handled before group resolution"),
        Cmd::Daemon { .. } | Cmd::Hold { .. } | Cmd::CheckHost { .. } | Cmd::Group(_) | Cmd::Heavy { .. } => {
            unreachable!()
        }
    }
}
