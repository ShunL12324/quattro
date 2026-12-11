//! A group's attachments: files kept under `<cwd>/.quattro/attachments/`, so the chat can show them
//! whatever happens to the original. Uploads land here, and so do local files a message links to:
//! `![what it shows](path)` (an image, shown where it stands in the text) or `[name](path)` (a file),
//! which are copied in and rewritten to `attachment:<name>`.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use anyhow::{Context, Result, bail};
use regex::Regex;

/// The folder a group's attachments are kept in.
pub fn dir(cwd: &Path) -> PathBuf {
    cwd.join(".quattro").join("attachments")
}

/// A stored name: a time stamp (unique, sortable) and the original name with only safe characters.
pub fn stored_name(original: &str) -> String {
    let safe: String =
        original.chars().map(|c| if c.is_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
    format!("{}-{safe}", chrono::Utc::now().format("%Y%m%d-%H%M%S%3f"))
}

/// The file behind a stored name (refuses names that reach outside the folder).
pub fn named(cwd: &Path, name: &str) -> Result<PathBuf> {
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        bail!("not an attachment name");
    }
    let path = dir(cwd).join(name);
    if !path.is_file() {
        return Err(crate::coded::coded("attachment_not_found", serde_json::json!({}), "no such attachment"));
    }
    Ok(path)
}

/// A stored file's name as people gave it (the time stamp of `stored_name` left out).
pub fn display_name(path: &Path) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    static STAMP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d{8}-\d{9}-").expect("stamp pattern"));
    STAMP.replace(&name, "").into_owned()
}

/// The stored names a message's text links to (`attachment:<name>`).
pub fn linked_names(text: &str) -> Vec<String> {
    static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"attachment:([^)\s]+)").expect("name pattern"));
    NAME.captures_iter(text).map(|c| c[1].to_string()).collect()
}

/// `[label](target)` and `![label](target)`; a target may be wrapped in `<…>` (paths with spaces).
static LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(!?)\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\s]+))\)").expect("link pattern"));
/// Code (fenced or inline), which is left as written.
static CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"```[\s\S]*?```|`[^`\n]*`").expect("code pattern"));

/// A link target that names a local file: not a URL (a one-letter "scheme" is a Windows drive).
fn local_file(target: &str, cwd: &Path) -> Option<PathBuf> {
    let scheme = target.split_once(':').map(|(s, _)| s).filter(|s| {
        s.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
            && s.starts_with(|c: char| c.is_ascii_alphabetic())
    });
    if scheme.is_some_and(|s| s.len() > 1) || target.starts_with('#') || not_network(target).is_err() {
        return None;
    }
    let expanded = match target.strip_prefix("~") {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            dirs::home_dir()?.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => PathBuf::from(target),
    };
    let path = if expanded.is_absolute() { expanded } else { cwd.join(expanded) };
    path.canonicalize().ok().filter(|p| p.is_file())
}

/// Refuses a path on another machine (`\\server\share`, `//server/share`): looking at it would
/// make Windows contact that machine with the user's credentials.
pub fn not_network(path: &str) -> Result<()> {
    let p = path.trim_start();
    if p.chars().take(2).filter(|c| matches!(c, '/' | '\\')).count() == 2 {
        bail!("not an attachment of this group");
    }
    Ok(())
}

/// Every path is a file in the group's attachments folder (a message from a paired computer).
pub fn check_own(paths: &[String], cwd: &Path) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let dir = dir(cwd).canonicalize().map_err(|_| anyhow::anyhow!("not an attachment of this group"))?;
    for p in paths {
        not_network(p)?;
        let ok = Path::new(p).canonicalize().is_ok_and(|c| c.starts_with(&dir) && c.is_file());
        if !ok {
            bail!("not an attachment of this group: {p}");
        }
    }
    Ok(())
}

/// Copies the local files a message links to into the group's attachments and points the links at
/// the copies (`attachment:<name>`). Links to files that do not exist, URLs and code stay as written.
pub fn embed(text: &str, cwd: &Path) -> Result<String> {
    if !text.contains("](") {
        return Ok(text.to_string());
    }
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for code in CODE.find_iter(text) {
        out.push_str(&rewrite(&text[last..code.start()], cwd)?);
        out.push_str(code.as_str());
        last = code.end();
    }
    out.push_str(&rewrite(&text[last..], cwd)?);
    Ok(out)
}

fn rewrite(prose: &str, cwd: &Path) -> Result<String> {
    let mut out = String::with_capacity(prose.len());
    let mut last = 0;
    for c in LINK.captures_iter(prose) {
        let whole = c.get(0).expect("whole match");
        let target = c.get(3).or(c.get(4)).map_or("", |m| m.as_str()).trim();
        let Some(file) = local_file(target, cwd) else { continue };
        let name = stored_name(&file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
        let dir = dir(cwd);
        std::fs::create_dir_all(&dir)?;
        // a file already kept here is linked as it is
        let name = if file.parent().and_then(|p| p.canonicalize().ok()) == dir.canonicalize().ok() {
            file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name)
        } else {
            std::fs::copy(&file, dir.join(&name)).with_context(|| format!("copying {}", file.display()))?;
            name
        };
        out.push_str(&prose[last..whole.start()]);
        out.push_str(&format!("{}[{}](attachment:{name})", &c[1], &c[2]));
        last = whole.end();
    }
    out.push_str(&prose[last..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_files_are_kept_and_links_point_at_the_copies() {
        let cwd = std::env::temp_dir().join(format!("quattro-attach-test-{}", std::process::id()));
        std::fs::create_dir_all(cwd.join("out")).unwrap();
        std::fs::write(cwd.join("out/render.png"), b"png").unwrap();
        std::fs::write(cwd.join("my notes.md"), b"# notes").unwrap();

        let text = "看图：\n![渲染](out/render.png)\n还有 [笔记](<my notes.md>)、[网站](https://example.com)、\
                    [不存在](nope.png) 和 `![代码](out/render.png)`";
        let out = embed(text, &cwd).unwrap();
        assert!(out.contains("![渲染](attachment:"), "{out}");
        assert!(out.contains("[笔记](attachment:"), "{out}");
        assert!(out.contains("[网站](https://example.com)"));
        assert!(out.contains("[不存在](nope.png)"));
        assert!(out.contains("`![代码](out/render.png)`"), "code is left alone: {out}");
        let kept = std::fs::read_dir(dir(&cwd)).unwrap().count();
        assert_eq!(kept, 2);
        // a stored name serves only from the folder
        let name = out.split("attachment:").nth(1).unwrap().split(')').next().unwrap();
        assert!(named(&cwd, name).is_ok());
        assert!(named(&cwd, "../my notes.md").is_err());
        let _ = std::fs::remove_dir_all(cwd);
    }
}
