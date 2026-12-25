//! Checks that passed, by the exact content they passed on: `quattro heavy` says so instead of running
//! the same check on the same files again, whoever asks and in whichever worktree.
//!
//! The content is every file git would commit now, changed and new ones included, as one tree. What git
//! ignores (installed packages, build output) and the tools themselves are not in it: `--again` is for those.

use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// A pass is forgotten after so many days.
const KEPT: u64 = 14 * 24 * 60 * 60;

#[derive(Serialize, Deserialize, Debug)]
pub struct Pass {
    pub member: String,
    /// The command in a few words (crate::leftovers::brief).
    pub what: String,
    /// When it ended, and how long it took (seconds).
    pub at: i64,
    pub took: u64,
}

/// A check on the content of a folder now.
pub struct Check {
    file: PathBuf,
}

impl Check {
    /// `None` for a command that is no check, or outside a git repository.
    pub fn of(home: &Path, dir: &Path, cmd: &[String]) -> Option<Self> {
        // (a worktree has no settings of its own: the project's)
        let named = || is_named(cmd, &crate::project::Project::of(&main_folder(dir).unwrap_or_default()).checks);
        if !is_check(cmd) && !named() {
            return None;
        }
        let (tree, folder) = content(dir)?;
        let mut h = Sha256::new();
        let env = std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v)));
        let mut env: Vec<String> =
            env.filter(|(k, _)| matters(k)).map(|(k, v)| format!("{k}={}", v.to_string_lossy())).collect();
        env.sort();
        for part in [&tree, &folder].into_iter().chain(cmd).chain(&env) {
            h.update(part.as_bytes());
            h.update([0]);
        }
        let key: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
        Some(Self { file: home.join("heavy").join("passed").join(key) })
    }

    pub fn passed(&self) -> Option<Pass> {
        let pass: Pass = serde_json::from_str(&std::fs::read_to_string(&self.file).ok()?).ok()?;
        (chrono::Utc::now().timestamp() - pass.at < KEPT as i64).then_some(pass)
    }

    pub fn remember(&self, pass: &Pass) -> Result<()> {
        let dir = self.file.parent().context("no folder")?;
        std::fs::create_dir_all(dir)?;
        for old in std::fs::read_dir(dir)?.flatten() {
            let age = old.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
            if age.is_some_and(|a| a.as_secs() > KEPT) {
                let _ = std::fs::remove_file(old.path());
            }
        }
        Ok(std::fs::write(&self.file, serde_json::to_string(pass)?)?)
    }

    /// It failed on this content: a pass before was luck.
    pub fn forget(&self) {
        let _ = std::fs::remove_file(&self.file);
    }

    /// The same check on the same content.
    pub fn same(&self, other: &Self) -> bool {
        self.file == other.file
    }
}

/// Variables that change what a check does. The rest of the environment differs from member to member.
fn matters(var: &str) -> bool {
    let var = var.to_ascii_uppercase();
    !matches!(var.as_str(), "CARGO_TARGET_DIR" | "CARGO_BUILD_JOBS" | "CARGO_HOME")
        && (var == "CI" || ["CARGO_", "RUST", "NODE_", "VITE_"].iter().any(|p| var.starts_with(p)))
}

/// A command that only says whether the files are right. Not a build (its output is what is wanted), and
/// nothing that writes a report or names a place outside the folder it runs in.
fn is_check(cmd: &[String]) -> bool {
    let Some((program, args)) = cmd.split_first() else { return false };
    let program = Path::new(program).file_stem().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let has = |a: &str| args.contains(&a);
    if !stays_inside(&args) {
        return false;
    }
    let rest = |from: usize| -> Vec<String> { args[from..].iter().map(|a| a.to_string()).collect() };
    let first = args.iter().position(|a| !a.starts_with(['-', '+']));
    let word = first.map_or("", |i| args[i]);
    match program.as_str() {
        "cargo" => match word {
            "test" | "nextest" => !has("--no-run"),
            "clippy" | "check" => !has("--fix"),
            "fmt" => has("--check"),
            _ => false,
        },
        "pnpm" | "npm" | "yarn" | "bun" => {
            let mut i = 0;
            while let Some(a) = args.get(i) {
                match *a {
                    "-C" | "--dir" | "--filter" | "-F" | "--prefix" => i += 2,
                    "run" => i += 1,
                    "exec" => return is_check(&rest(i + 1)),
                    a if a.starts_with('-') => i += 1,
                    script => {
                        let kind = script.split(':').next().unwrap_or(script);
                        return matches!(kind, "test" | "check" | "lint" | "typecheck" | "type-check")
                            && !["fix", "watch", "update"].iter().any(|w| script.contains(w));
                    }
                }
            }
            false
        }
        "npx" | "pnpx" | "bunx" => first.is_some_and(|i| is_check(&rest(i))),
        "tsc" => has("--noEmit"),
        "eslint" => !has("--fix"),
        "prettier" => has("--check"),
        "vitest" => word == "run",
        "jest" | "pytest" | "mypy" => true,
        "ruff" => word == "check" && !has("--fix"),
        "go" => matches!(word, "test" | "vet"),
        "node" => has("--test"),
        "python" | "python3" | "py" => args.first() == Some(&"-m") && is_check(&rest(1)),
        // one plain command in a shell
        "bash" | "sh" | "zsh" => match args[..] {
            ["-c" | "-lc", script]
                if script.chars().all(|c| c.is_alphanumeric() || c == ' ' || "-_./:=@+".contains(c)) =>
            {
                is_check(&script.split_whitespace().map(String::from).collect::<Vec<_>>())
            }
            _ => false,
        },
        _ => false,
    }
}

/// The project calls it a check: one of `checks` with whatever follows.
fn is_named(cmd: &[String], checks: &[String]) -> bool {
    let Some((program, args)) = cmd.split_first() else { return false };
    let program = Path::new(program).file_stem().unwrap_or_default().to_string_lossy();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let words: Vec<&str> = std::iter::once(&*program).chain(args.iter().copied()).collect();
    stays_inside(&args)
        && checks.iter().any(|c| {
            let c: Vec<&str> = c.split_whitespace().collect();
            !c.is_empty() && words.starts_with(&c)
        })
}

/// No output file is asked for, and no path leads out of the folder (another folder's content is not known).
fn stays_inside(args: &[&str]) -> bool {
    !args.iter().any(|a| {
        let value = a.split_once('=').map_or(*a, |(_, v)| v);
        a.starts_with("--out")
            || *a == "-o"
            || a.starts_with("--coverage")
            || value.split(['/', '\\']).any(|p| p == "..")
            || value.starts_with(['/', '\\', '~'])
            || Path::new(value).is_absolute()
    })
}

fn git(dir: &Path, env: &[(&str, &Path)], args: &[&str]) -> Result<String> {
    let out = Command::new("git").current_dir(dir).envs(env.iter().copied()).args(args).output()?;
    ensure!(out.status.success(), "git {}: {}", args[0], String::from_utf8_lossy(&out.stderr));
    Ok(String::from_utf8(out.stdout)?.trim_end().to_string())
}

fn path(dir: &Path, what: &str) -> Result<PathBuf> {
    Ok(dir.join(git(dir, &[], &["rev-parse", "--path-format=absolute", "--git-path", what])?))
}

/// The folder of the repository itself, for one of its worktrees too.
fn main_folder(dir: &Path) -> Option<PathBuf> {
    let common = git(dir, &[], &["rev-parse", "--path-format=absolute", "--git-common-dir"]).ok()?;
    Some(Path::new(&common).parent()?.to_path_buf())
}

/// What the repository of `dir` holds now as the id of a git tree, and where in it `dir` is.
fn content(dir: &Path) -> Option<(String, String)> {
    let tree = || -> Result<(String, String)> {
        let top = PathBuf::from(git(dir, &[], &["rev-parse", "--show-toplevel"])?);
        let folder = git(dir, &[], &["rev-parse", "--show-prefix"])?;
        // with an index and an object store of our own: the repository is not touched
        let own = tempfile::tempdir()?;
        let (index, objects) = (own.path().join("index"), own.path().join("objects"));
        std::fs::create_dir(&objects)?;
        let real = path(dir, "index")?;
        if real.exists() {
            std::fs::copy(&real, &index)?;
            // (git looks again at files as new as its index: the copy is as old as the original)
            let written = std::fs::metadata(&real)?.modified()?;
            std::fs::File::options().write(true).open(&index)?.set_modified(written)?;
        }
        let store = path(dir, "objects")?;
        let env: [(&str, &Path); 3] = [
            ("GIT_INDEX_FILE", &index),
            ("GIT_OBJECT_DIRECTORY", &objects),
            ("GIT_ALTERNATE_OBJECT_DIRECTORIES", &store),
        ];
        // (attachments and Quattro's own settings are no part of the project)
        git(&top, &env, &["add", "--all", "--", ".", ":(exclude,top).quattro"])?;
        // (a repository inside is only its commit here, whatever its files are)
        ensure!(!git(&top, &env, &["ls-files", "--stage"])?.lines().any(|l| l.starts_with("160000")), "a submodule");
        Ok((git(&top, &env, &["write-tree"])?, folder))
    };
    tree().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(cmd: &str) -> Vec<String> {
        cmd.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn what_is_a_check() {
        for yes in [
            "cargo test -p quattro",
            "cargo clippy --all-targets",
            "cargo fmt --check",
            "pnpm check",
            "pnpm.cmd -s check",
            "pnpm -C apps/gui run test:unit",
            "npx tsc --noEmit",
            "pnpm exec eslint src",
            "python -m pytest -q",
        ] {
            assert!(is_check(&words(yes)), "{yes}");
        }
        for no in [
            "cargo build --release",
            "cargo test --no-run",
            "cargo fmt",
            "cargo test --manifest-path ../other/Cargo.toml",
            "cargo test --manifest-path=/other/Cargo.toml",
            "pnpm build",
            "pnpm lint:fix",
            "pnpm layout",
            "npx vite build",
            "npx tsc",
            "node glass.mjs test",
            "pnpm test --coverage",
        ] {
            assert!(!is_check(&words(no)), "{no}");
        }
        let sh = |script: &str| is_check(&["bash".into(), "-c".into(), script.into()]);
        assert!(sh("pnpm check") && !sh("pnpm check; rm x") && !sh("pnpm check > out.txt"));
        let named = ["pnpm layout".to_string()];
        assert!(is_named(&words("pnpm layout --only chat"), &named));
        assert!(!is_named(&words("pnpm layout --out pictures"), &named) && !is_named(&words("pnpm look"), &named));
    }

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let run = |args: &[&str]| git(dir.path(), &[], args).unwrap();
        run(&["init", "-q"]);
        std::fs::write(dir.path().join(".gitignore"), "out\n").unwrap();
        std::fs::write(dir.path().join("a.txt"), "one").unwrap();
        run(&["add", "."]);
        run(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a"]);
        dir
    }

    /// Changes not committed and new files count, a commit of the same files does not, nor what git
    /// ignores; the repository's own index stays as it is.
    #[test]
    fn the_content_is_what_the_files_hold() {
        let dir = repo();
        let at = dir.path();
        let tree = || content(at).unwrap().0;
        let first = tree();
        std::fs::write(at.join("out"), "x").unwrap();
        assert_eq!(tree(), first);
        std::fs::create_dir(at.join(".quattro")).unwrap();
        std::fs::write(at.join(".quattro/x"), "x").unwrap();
        assert_eq!(tree(), first);
        std::fs::remove_dir_all(at.join(".quattro")).unwrap();
        std::fs::write(at.join("a.txt"), "two").unwrap();
        let changed = tree();
        assert_ne!(changed, first);
        std::fs::write(at.join("b.txt"), "new").unwrap();
        let with_new = tree();
        assert_ne!(with_new, changed);
        assert_eq!(git(at, &[], &["diff", "--cached", "--name-only"]).unwrap(), "");
        git(at, &[], &["add", "."]).unwrap();
        git(at, &[], &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "b"]).unwrap();
        assert_eq!(tree(), with_new);
        std::fs::create_dir(at.join("sub")).unwrap();
        assert_eq!(content(&at.join("sub")).unwrap(), (with_new, "sub/".into()));
        assert!(content(tempfile::tempdir().unwrap().path()).is_none(), "no repository");
    }

    #[test]
    fn a_pass_holds_for_its_content_and_command() {
        let (home, dir) = (tempfile::tempdir().unwrap(), repo());
        let check = |cmd: &str| Check::of(home.path(), dir.path(), &words(cmd)).unwrap();
        let pass = |at| Pass { member: "kai".into(), what: "cargo test".into(), at, took: 60 };
        let now = chrono::Utc::now().timestamp();
        assert!(check("cargo test").passed().is_none());
        check("cargo test").remember(&pass(now)).unwrap();
        assert_eq!(check("cargo test").passed().unwrap().member, "kai");
        assert!(check("cargo test -p x").passed().is_none());
        assert!(Check::of(home.path(), dir.path(), &words("cargo build")).is_none());
        std::fs::write(dir.path().join("a.txt"), "changed").unwrap();
        assert!(check("cargo test").passed().is_none());
        std::fs::write(dir.path().join("a.txt"), "one").unwrap();
        assert!(check("cargo test").passed().is_some(), "the old content again");
        check("cargo test").forget();
        assert!(check("cargo test").passed().is_none());
        check("cargo test").remember(&pass(now - KEPT as i64 - 1)).unwrap();
        assert!(check("cargo test").passed().is_none(), "too old");
        // the project's own checks, from one of its worktrees too
        assert!(Check::of(home.path(), dir.path(), &words("pnpm layout")).is_none());
        std::fs::create_dir(dir.path().join(".quattro")).unwrap();
        std::fs::write(dir.path().join(".quattro/settings.json"), r#"{ "checks": ["pnpm layout"] }"#).unwrap();
        let tree = home.path().join("tree");
        git(dir.path(), &[], &["worktree", "add", "-q", "--detach", &tree.to_string_lossy()]).unwrap();
        assert!(Check::of(home.path(), &tree, &words("pnpm layout")).is_some());
    }
}
