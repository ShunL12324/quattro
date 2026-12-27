//! Group knowledge base commands (`lib`).

use std::io::Read;
use std::path::PathBuf;

use anyhow::{Context, Result};
use serde_json::{Value, json};

use super::args::LibCmd;
use super::client::{Ctx, urlencode};
use super::input::{check_text, piped_input};

pub(super) fn lib(ctx: &Ctx, cmd: Option<LibCmd>) -> Result<()> {
    let c = &ctx.client;
    let by = urlencode(&ctx.me);
    let doc_path = |name: &str, rest: &str| ctx.path(&format!("/library/doc?name={}&by={by}{rest}", urlencode(name)));
    match cmd {
        None => {
            let docs: Vec<crate::library::Doc> = c.json("GET", &ctx.path(&format!("/library?by={by}")), None)?;
            if docs.is_empty() {
                println!(
                    "the group knowledge base is empty (`quattro lib add NAME --summary \"…\"` creates the first document)"
                );
            }
            for d in &docs {
                println!("{}", crate::library::format_doc(d));
            }
        }
        Some(LibCmd::Read { names }) => {
            for (i, name) in names.iter().enumerate() {
                let v: Value = c.json("GET", &doc_path(name, ""), None)?;
                let d: crate::library::Doc = serde_json::from_value(v.clone())?;
                if i > 0 {
                    println!();
                }
                println!("{}\npath: {}\n", crate::library::format_doc(&d), v["path"].as_str().unwrap_or_default());
                match v["text"].as_str() {
                    Some(t) => println!("{}", t.trim_end()),
                    None if v["too_large"] == true => {
                        println!("(too large to print here: read the file at its path, in parts)");
                    }
                    None => println!("(not text: open the file at its path)"),
                }
            }
        }
        Some(LibCmd::Search { words }) => {
            let hits: Vec<Value> =
                c.json("GET", &ctx.path(&format!("/library/search?q={}", urlencode(&words.join(" ")))), None)?;
            if hits.is_empty() {
                println!("no document mentions {:?}", words.join(" "));
            }
            for h in &hits {
                let d: crate::library::Doc = serde_json::from_value(h["doc"].clone())?;
                println!("{}", crate::library::format_doc(&d));
                for l in h["lines"].as_array().into_iter().flatten() {
                    println!("    {}: {}", l[0], l[1].as_str().unwrap_or_default());
                }
            }
        }
        Some(LibCmd::Add { name, summary, file }) => {
            let body = lib_body(file, true)?.unwrap_or_default();
            lib_write(ctx, &doc_path(&name, &lib_query("add", summary.as_deref(), false)), &body)?;
        }
        Some(LibCmd::Update { name, summary, file }) => {
            // a new summary alone keeps the text
            let body = lib_body(file, summary.is_none())?;
            let query = lib_query("update", summary.as_deref(), body.is_none());
            lib_write(ctx, &doc_path(&name, &query), &body.unwrap_or_default())?;
        }
        Some(LibCmd::Move { from, to }) => {
            let _: Value = c.json(
                "POST",
                &ctx.path(&format!("/library/batch?by={by}")),
                Some(json!({"ops":[{"op":"move","from":from,"to":to}]})),
            )?;
            println!("moved {from} to {to}");
        }
        Some(LibCmd::Rm { name }) => {
            let v: Value = c.json("DELETE", &doc_path(&name, ""), None)?;
            println!("removed {} (restorable in the app)", v["name"].as_str().unwrap_or(&name));
        }
    }
    Ok(())
}

/// A document's new content: the file given, else stdin when `stdin`.
fn lib_body(file: Option<PathBuf>, stdin: bool) -> Result<Option<Vec<u8>>> {
    let input: Box<dyn Read> = match file {
        Some(path) => {
            let f = std::fs::File::open(&path).with_context(|| format!("reading {}", path.display()))?;
            if f.metadata()?.len() > crate::library::MAX_WRITE {
                return Err(crate::library::too_large());
            }
            Box::new(f)
        }
        None if stdin => Box::new(piped_input()?),
        None => return Ok(None),
    };
    let mut bytes = Vec::new();
    input.take(crate::library::MAX_WRITE + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > crate::library::MAX_WRITE {
        return Err(crate::library::too_large());
    }
    // text the shell rewrote is refused, as for messages
    if let Ok(t) = std::str::from_utf8(&bytes) {
        check_text(t)?;
    }
    Ok(Some(bytes))
}

fn lib_query(mode: &str, summary: Option<&str>, keep: bool) -> String {
    let mut q = format!("&mode={mode}");
    if let Some(s) = summary {
        q.push_str(&format!("&summary={}", urlencode(s)));
    }
    if keep {
        q.push_str("&keep=1");
    }
    q
}

fn lib_write(ctx: &Ctx, path: &str, body: &[u8]) -> Result<()> {
    let v = ctx.client.upload(path, body)?;
    let d: crate::library::Doc = serde_json::from_value(v)?;
    println!("{}", crate::library::format_doc(&d));
    Ok(())
}
