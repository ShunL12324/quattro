//! The environment Quattro gives a member's engine: who the member is, where the daemon is, its own
//! temp folder, and PATH with `quattro` first. Made here for all engines, for a turn ([`member`])
//! and for the preview in Settings ([`placeholders`]); a launch setting may not change it
//! ([`reserved`]).

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use super::Engine;
use crate::app::App;
use crate::model::Member;

const PATH: &str = "PATH";

/// Where tools look for "the temp folder".
const TEMP: [&str; 3] = ["TEMP", "TMP", "TMPDIR"];

/// The environment of `member`'s turns in `group_id`.
pub(crate) async fn member(app: &App, group_id: i64, member: &Member) -> Vec<(String, String)> {
    let temp = crate::runtime::leftovers::temp_dir(&app.cfg.home, member.id);
    build(app, &group_id.to_string(), &member.name, &temp.to_string_lossy()).await
}

/// The same with a member's own values as placeholders.
pub(super) async fn placeholders(app: &App) -> Vec<(String, String)> {
    build(app, "<group id>", "<member>", "<member temp folder>").await
}

// The order counts too: a running agy process starts again when this differs (agy::agent).
async fn build(app: &App, group: &str, member: &str, temp: &str) -> Vec<(String, String)> {
    let path = path_with_bin(&app.cfg.bin, &crate::runtime::user_path::get().await);
    let mut env = vec![
        ("QUATTRO_URL", format!("http://127.0.0.1:{}", app.cfg.port)),
        ("QUATTRO_GROUP", group.to_string()),
        ("QUATTRO_MEMBER", member.to_string()),
        // where the CLI finds the daemon should it move to another port (crate::daemon::address)
        ("QUATTRO_HOME", app.cfg.home.to_string_lossy().into_owned()),
        // which Quattro its processes belong to
        (crate::runtime::leftovers::ENV, crate::runtime::leftovers::owner(&app.cfg.home)),
        (crate::daemon::auth::ENV, app.cfg.token.clone()),
    ];
    // files its tools put in "the temp folder" land in a folder of its own (crate::runtime::leftovers)
    env.extend(TEMP.map(|k| (k, temp.to_string())));
    env.push((PATH, path.to_string_lossy().into_owned()));
    env.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

/// The user's PATH with the folder of `quattro` first, so agents find it.
fn path_with_bin(bin: &Path, path: &OsStr) -> OsString {
    let mut dirs: Vec<PathBuf> = bin.parent().map(|d| vec![d.to_path_buf()]).unwrap_or_default();
    dirs.extend(std::env::split_paths(path));
    std::env::join_paths(dirs).unwrap_or_default()
}

/// What one engine's processes get besides.
pub(super) fn engines_own(engine: Engine) -> &'static [(&'static str, &'static str)] {
    match engine {
        // it does not update itself under a running member
        Engine::Agy => &[("AGY_CLI_DISABLE_AUTO_UPDATE", "true")],
        Engine::Claude | Engine::Codex => &[],
    }
}

/// Whether Quattro sets `key` for `engine` (or may, with a name of its own).
pub(super) fn reserved(engine: Engine, key: &str) -> bool {
    let k = key.to_ascii_uppercase();
    k.starts_with("QUATTRO_")
        || k == PATH
        || TEMP.contains(&k.as_str())
        || engines_own(engine).iter().any(|(own, _)| *own == k)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Config;
    use crate::engine::launch::Launch;
    use crate::store::Store;

    /// What each engine's process and its preview get, name by name and in order.
    #[tokio::test]
    async fn every_engine_gets_the_same_environment_in_a_turn_and_in_the_preview() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().to_path_buf();
        let bin = home.join("bin").join("quattro");
        let cfg = Config { home: home.clone(), port: 4711, max_running: 8, bin, token: "secret".into() };
        let app = App::new(cfg, Store::memory());
        let mut kai = Member::stand_in("claude");
        (kai.id, kai.name) = (7, "kai".into());

        let users = crate::runtime::user_path::get().await;
        let dirs = std::iter::once(home.join("bin")).chain(std::env::split_paths(&*users));
        let path = std::env::join_paths(dirs).unwrap().to_string_lossy().into_owned();
        let expected = |group: &str, member: &str, temp: &str| -> Vec<(String, String)> {
            [
                ("QUATTRO_URL", "http://127.0.0.1:4711"),
                ("QUATTRO_GROUP", group),
                ("QUATTRO_MEMBER", member),
                ("QUATTRO_HOME", &home.to_string_lossy()),
                ("QUATTRO_OWNER", &crate::runtime::leftovers::owner(&home)),
                ("QUATTRO_TOKEN", "secret"),
                ("TEMP", temp),
                ("TMP", temp),
                ("TMPDIR", temp),
                ("PATH", &path),
            ]
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .to_vec()
        };
        let temp = crate::runtime::leftovers::temp_dir(&home, 7);
        assert_eq!(member(&app, 3, &kai).await, expected("3", "kai", &temp.to_string_lossy()));
        let shown = placeholders(&app).await;
        assert_eq!(shown, expected("<group id>", "<member>", "<member temp folder>"));

        let launch = Launch::default();
        for engine in Engine::all() {
            let (parts, gets) = match engine {
                Engine::Claude => (crate::engine::claude::preview(&launch, &shown), shown.clone()),
                // one server for all its members, who get theirs with their threads
                Engine::Codex => (crate::engine::codex::preview(&launch, &home, &shown), shown[9..].to_vec()),
                Engine::Agy => {
                    let mut all = shown.clone();
                    all.push(("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "true".into()));
                    (crate::engine::agy::preview(&launch, &shown), all)
                }
            };
            // (Claude also shows what the daemon passes on)
            let env: Vec<_> =
                parts.env.iter().filter(|e| e.from == "quattro").map(|e| (e.key.clone(), e.value.clone())).collect();
            let gets: Vec<_> = gets.iter().map(|(k, v)| (k.clone(), crate::engine::launch::masked(k, v))).collect();
            assert_eq!(env, gets, "{}", engine.name());
            for (k, _) in &env {
                assert!(reserved(engine, k) && reserved(engine, &k.to_ascii_lowercase()), "{k}");
            }
            assert_eq!(reserved(engine, "AGY_CLI_DISABLE_AUTO_UPDATE"), engine == Engine::Agy);
            assert!(reserved(engine, "QUATTRO_ANYTHING") && !reserved(engine, "HTTPS_PROXY"));
        }
    }
}
