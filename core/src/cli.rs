//! The command line: the core itself, and what members say and do from inside their sessions.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use serde_json::{Value, json};

use crate::contract::{Id, Refused};
use crate::engine::{Engines, hold};
use crate::{core, file, store};

#[derive(Parser)]
#[command(name = "quattro", version, about = "Quattro: posts that members see through")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run the background process in the foreground
    #[command(hide = true)]
    Core,
    /// Keep an engine's process running without the core
    #[command(hide = true)]
    Hold {
        #[arg(long)]
        setup: String,
        dir: PathBuf,
        #[arg(last = true, required = true)]
        command: Vec<OsString>,
    },
    /// Say something in the post; without --to it answers what woke you
    Say {
        /// The comment to answer
        #[arg(long, value_name = "COMMENT")]
        to: Option<i64>,
        /// Attach a file (repeat for more)
        #[arg(long, value_name = "PATH")]
        attach: Vec<PathBuf>,
        /// The text, or - to read it from stdin
        #[arg(allow_hyphen_values = true, required_unless_present = "attach")]
        text: Option<String>,
    },
    /// Find posts and comments in your project; @name: only what they wrote; #N goes directly to a post
    Find {
        #[arg(required = true, num_args = 1..)]
        words: Vec<String>,
    },
    /// The whole post, with anything new; or another post of the project
    Read {
        /// The other post's number
        #[arg(value_name = "#N")]
        post: Option<String>,
    },
    /// Name the post and file it
    Title {
        title: String,
        #[arg(long)]
        section: Option<String>,
    },
    /// The post is solved, with one line on how it ended; an answer given with it is said first
    Solve {
        result: String,
        /// One step left for the boss
        #[arg(long)]
        todo: Option<String>,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        section: Option<String>,
        /// A solved post whose result this one changed
        #[arg(long, value_name = "#N", value_delimiter = ',')]
        replaces: Vec<String>,
        /// The answer to what woke you, or - to read it from stdin
        #[arg(allow_hyphen_values = true)]
        text: Option<String>,
    },
    /// A new member, for this post or, with --stay, for good
    Hire {
        name: String,
        /// What it is for, in a few words
        role: String,
        #[arg(long)]
        stay: bool,
    },
    /// A new piece of work; prints its number
    Start {
        title: String,
        /// Its owner
        #[arg(long, value_name = "NAME")]
        to: String,
        /// Someone who looks on
        #[arg(long, value_name = "NAME")]
        with: Vec<String>,
        /// A piece that must be done first
        #[arg(long, value_name = "PIECE", value_delimiter = ',')]
        after: Vec<i64>,
        /// What to do, or - to read it from stdin
        #[arg(allow_hyphen_values = true)]
        text: String,
    },
    /// A piece that is done but did not go in by itself goes in now
    Merge { piece: i64 },
    /// The piece ends without being done; its branch is kept
    Drop { piece: i64, why: String },
    /// Ask the boss what you cannot decide; the answer wakes you. A new question takes the place of the open one
    /// about the same piece, or about the post
    Ask {
        /// The piece it is about, if it is about one
        #[arg(long, value_name = "PIECE")]
        work: Option<i64>,
        /// One of two to four answers to choose from
        #[arg(long, value_name = "TEXT")]
        option: Vec<String>,
        /// The option you would take: 1 is the first
        #[arg(long, value_name = "N")]
        best: Option<i64>,
        /// The question, or - to read it from stdin
        #[arg(allow_hyphen_values = true)]
        text: String,
    },
    /// The question is settled in another way
    Withdraw { question: i64 },
    /// Split off something else that the boss wrote; prints the new post's number
    Post {
        /// The boss's comment it was in (else the post's own text)
        #[arg(long, value_name = "COMMENT")]
        from: Option<i64>,
        /// The new post's text, or - to read it from stdin; without it, that comment's
        #[arg(allow_hyphen_values = true)]
        text: Option<String>,
    },
    /// This post is about the same as another one, which goes on with it
    Join {
        #[arg(value_name = "#N")]
        into: String,
    },
    /// Your post needs what another one is making; you are woken once that is solved
    Wait {
        #[arg(value_name = "#N")]
        other: String,
    },
    /// Before you change files; prints the folder to do it in
    Branch,
    /// Your piece is done, with one line on what there is now
    Done {
        result: String,
        /// Your piece, when the turn is about someone else's
        #[arg(long)]
        piece: Option<i64>,
    },
}

pub fn main() -> Result<()> {
    match Cli::parse().command {
        Command::Core => {
            let runtime = tokio::runtime::Runtime::new()?;
            // (the settings show the engines without a wait)
            runtime.spawn(crate::engine::info::list());
            let ran = runtime.block_on(core::serve(&core::home(), Engines::real()))?;
            runtime.shutdown_background();
            if !ran {
                println!("a core runs already");
            }
            Ok(())
        }
        Command::Hold { setup, dir, command } => {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
            let held = runtime.block_on(hold::hold(&dir, &setup, &command));
            runtime.shutdown_background();
            held
        }
        Command::Say { to, text, attach } => {
            let mut body = text.map(given).transpose()?.unwrap_or_default();
            if !attach.is_empty() {
                let session = Session::from_env()?;
                for path in attach {
                    let link = file::link(&session.upload(&path)?);
                    if !body.is_empty() {
                        body.push_str("\n\n");
                    }
                    body.push_str(&link);
                }
            }
            let did = act(json!({ "do": "say", "parent": to.map(Id), "body": body }))?;
            print(&format!("said (comment {did})\n"))
        }
        Command::Find { words } => {
            let session = Session::from_env()?;
            let answer = session
                .agent()
                .get(format!("{}/find", session.url))
                .query("q", words.join(" "))
                .header("authorization", format!("Bearer {}", session.token))
                .header("accept", "text/plain")
                .call()?;
            print(&Session::answer(answer)?)
        }
        Command::Read { post } => {
            let path = match post {
                Some(n) => format!("/read?post={}", n.trim_start_matches('#')),
                None => "/read".into(),
            };
            print(&Session::from_env()?.post(&path, None)?)
        }
        Command::Ask { work, option, best, text } => {
            let body = given(text)?;
            let best = best.map(|n| n - 1);
            let ask = json!({ "do": "ask", "work": work, "body": body, "options": option, "best": best });
            print(&format!("asked (comment {}); the answer wakes you\n", act(ask)?))
        }
        Command::Withdraw { question } => {
            act(json!({ "do": "withdraw", "question": question }))?;
            print("withdrawn\n")
        }
        Command::Post { from, text } => {
            let body = text.map(given).transpose()?.unwrap_or_default();
            let post = act(json!({ "do": "post", "from": from, "body": body }))?;
            print(&format!("{}\n", Session::from_env()?.post(&format!("/number?post={post}"), None)?))
        }
        Command::Join { into } => {
            act(json!({ "do": "join", "into": into }))?;
            print("joined\n")
        }
        Command::Wait { other } => {
            act(json!({ "do": "wait", "other": other }))?;
            print("waiting; end your turn, you are woken once it is solved\n")
        }
        Command::Title { title, section } => {
            act(json!({ "do": "title", "title": title, "section": section }))?;
            print("named\n")
        }
        Command::Solve { result, todo, title, section, replaces, text } => {
            let body = text.map(given).transpose()?;
            let mut solve = json!({ "do": "solve", "result": result, "todo": todo, "title": title, "section": section, "body": body });
            solve["replaces"] = replaces.into();
            act(solve)?;
            print("solved\n")
        }
        Command::Hire { name, role, stay } => {
            act(json!({ "do": "hire", "name": name, "role": role, "stay": stay }))?;
            print(&format!("{name} is here\n"))
        }
        Command::Start { title, to, with, after, text } => {
            let body = given(text)?;
            let start =
                json!({ "do": "start", "title": title, "body": body, "owner": to, "helpers": with, "after": after });
            print(&format!("piece {}\n", act(start)?))
        }
        Command::Merge { piece } => {
            act(json!({ "do": "merge", "work": piece }))?;
            print("merged\n")
        }
        Command::Drop { piece, why } => {
            act(json!({ "do": "drop", "work": piece, "result": why }))?;
            print("dropped\n")
        }
        Command::Branch => {
            act(json!({ "do": "branch" }))?;
            print(&format!("{}\n", Session::from_env()?.post("/folder", None)?))
        }
        Command::Done { result, piece } => {
            let mut done = json!({ "do": "done", "result": result });
            if let Some(piece) = piece {
                done["work"] = piece.into();
            }
            act(done)?;
            print("done\n")
        }
    }
}

fn given(text: String) -> Result<String> {
    if text == "-" { stdin() } else { Ok(text) }
}

fn stdin() -> Result<String> {
    let mut bytes = Vec::new();
    std::io::stdin().read_to_end(&mut bytes)?;
    // (PowerShell puts a byte order mark before what it pipes)
    Ok(String::from_utf8(bytes).context("the text is not UTF-8")?.trim_start_matches('\u{feff}').to_string())
}

fn print(text: &str) -> Result<()> {
    Ok(std::io::stdout().write_all(text.as_bytes())?)
}

/// Does it in the session's own post; the id of what it made.
fn act(mut what: Value) -> Result<i64> {
    let session = Session::from_env()?;
    what["key"] = store::random().into();
    let answer: Value = serde_json::from_str(&session.post("/do", Some(&what))?)?;
    answer["id"].as_i64().context("no id in the answer")
}

/// The core, as a member's session reaches it.
struct Session {
    url: String,
    token: String,
}

impl Session {
    fn from_env() -> Result<Self> {
        let var = |name: &str| {
            std::env::var(name)
                .ok()
                .filter(|v| !v.is_empty())
                .with_context(|| format!("this works only inside a member's session of Quattro ({name} is not set)"))
        };
        Ok(Self { url: var("QUATTRO_FORUM_URL")?, token: var("QUATTRO_FORUM_SESSION")? })
    }

    /// Asks again for a while when nobody answers: the core may be on its way back. The request keeps
    /// its key, so it is done once.
    fn post(&self, path: &str, body: Option<&Value>) -> Result<String> {
        let agent = self.agent();
        let send = || {
            let request = agent.post(format!("{}{path}", self.url));
            let request = request.header("authorization", format!("Bearer {}", self.token));
            match body {
                Some(b) => request.send_json(b),
                None => request.send_empty(),
            }
        };
        let mut tries = 0;
        let answer = loop {
            match send() {
                Ok(a) => break a,
                Err(_) if tries < 20 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_secs(1));
                }
                Err(e) => {
                    return Err(e).context("Quattro does not answer; look with `quattro read` whether it was done");
                }
            }
        };
        Self::answer(answer)
    }

    fn agent(&self) -> ureq::Agent {
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .proxy(None)
            .timeout_global(Some(Duration::from_secs(30)))
            .build()
            .new_agent()
    }

    fn upload(&self, path: &std::path::Path) -> Result<crate::contract::File> {
        let name = path.file_name().and_then(|s| s.to_str()).context("give a UTF-8 file name")?;
        let bytes = std::fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
        let meta = bytes.metadata()?;
        anyhow::ensure!(meta.is_file() && meta.len() <= file::LIMIT, "give a file of at most 100 MB");
        let answer = self
            .agent()
            .post(format!("{}/file", self.url))
            .query("name", name)
            .header("authorization", format!("Bearer {}", self.token))
            .send(bytes)?;
        Ok(serde_json::from_str(&Self::answer(answer)?)?)
    }

    fn answer(mut answer: ureq::http::Response<ureq::Body>) -> Result<String> {
        let text = answer.body_mut().read_to_string()?;
        if answer.status().is_success() {
            return Ok(text);
        }
        match serde_json::from_str::<Refused>(&text) {
            Ok(refused) => bail!("{}", refused.message),
            Err(_) => bail!("Quattro answered {}", answer.status()),
        }
    }
}
