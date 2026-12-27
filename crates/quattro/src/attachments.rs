//! A group's attachments: files kept under `<cwd>/.quattro/attachments/`, so the chat can show them
//! whatever happens to the original. Uploads land here, and so do local files a message links to:
//! `![what it shows](path)` (an image, shown where it stands in the text) or `[name](path)` (a file),
//! which are copied in and rewritten to `attachment:<name>`.

use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use anyhow::{Context, Result, bail};
use pulldown_cmark::{CowStr, Event, LinkType, Parser, Tag, TagEnd};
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
    if !is_stored_name(name) {
        bail!("not an attachment name");
    }
    let path = dir(cwd).join(name);
    if !path.is_file() {
        return Err(crate::coded::coded("attachment_not_found", serde_json::json!({}), "no such attachment"));
    }
    Ok(path)
}

fn is_stored_name(name: &str) -> bool {
    !name.starts_with('.') && !name.contains(['/', '\\']) && Path::new(name).file_name() == Some(name.as_ref())
}

/// A stored file's name as people gave it (the time stamp of `stored_name` left out).
pub fn display_name(path: &Path) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    static STAMP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d{8}-\d{9}-").expect("stamp pattern"));
    STAMP.replace(&name, "").into_owned()
}

/// The stored names a message's text links to (`attachment:<name>`).
pub fn linked_names(text: &str) -> Vec<String> {
    inline_links(text)
        .filter_map(|(_, target)| {
            target.strip_prefix("attachment:").filter(|name| is_stored_name(name)).map(str::to_owned)
        })
        .collect()
}

/// Source range and destination of each inline file or image link. A Markdown parser keeps
/// code, escaped examples, and reference/autolinks out of attachment processing.
fn inline_links(text: &str) -> impl Iterator<Item = (Range<usize>, CowStr<'_>)> {
    let mut links = Vec::new();
    let mut previous = 0..0;
    Parser::new(text).into_offset_iter().filter_map(move |(event, span)| {
        let child = std::mem::replace(&mut previous, span.clone());
        let dest = match event {
            Event::Start(Tag::Link { link_type, dest_url, .. } | Tag::Image { link_type, dest_url, .. }) => {
                links.push((link_type, dest_url));
                return None;
            }
            Event::End(TagEnd::Link | TagEnd::Image) => match links.pop() {
                Some((LinkType::Inline, dest)) => dest,
                _ => return None,
            },
            _ => return None,
        };
        // An empty label has no child event. Otherwise start after the last child, including
        // nested images, code and formatting; the closing delimiter of this link comes next.
        let label_end = if child == span { span.start } else { child.end };
        let tail = text.get(label_end..span.end.checked_sub(1)?)?;
        let (_, tail) = tail.split_once("](")?;
        let value = tail.trim_start();
        static DEST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:<(?:\\.|[^>\\])*>|[^\s]+)").unwrap());
        let raw = DEST.find(value)?;
        let start = span.end - 1 - value.len();
        let raw = raw.as_str();
        // Keep native Windows path separators even before Markdown punctuation.
        let literal = raw.strip_prefix('<').and_then(|v| v.strip_suffix('>')).unwrap_or(raw);
        let path = if cfg!(windows) && literal.contains('\\') { CowStr::Borrowed(literal) } else { dest };
        Some((start..start + raw.len(), path))
    })
}

#[expect(clippy::string_slice, reason = "the spans are the parser's, one after the other")]
pub(crate) fn rewrite_links(text: &str, mut replace: impl FnMut(&str) -> Result<Option<String>>) -> Result<String> {
    if !text.contains("](") {
        return Ok(text.to_owned());
    }
    let mut out = String::with_capacity(text.len());
    let mut written = 0;
    for (span, path) in inline_links(text) {
        if let Some(target) = replace(&path)? {
            out.push_str(&text[written..span.start]);
            out.push_str(&target);
            written = span.end;
        }
    }
    out.push_str(&text[written..]);
    Ok(out)
}

/// A link target that names a local file: not a URL (a one-letter "scheme" is a Windows drive).
fn local_file(target: &str, cwd: &Path) -> Option<PathBuf> {
    let scheme = target.split_once(':').filter(|(s, _)| {
        s.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
            && s.starts_with(|c: char| c.is_ascii_alphabetic())
    });
    if target.is_empty()
        || scheme.is_some_and(|(s, rest)| !cfg!(windows) || s.len() > 1 || rest.starts_with("//"))
        || target.starts_with('#')
        || not_network(target).is_err()
    {
        return None;
    }
    let expanded = match target.strip_prefix("~") {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            dirs::home_dir()?.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => PathBuf::from(target),
    };
    Some(cwd.join(expanded))
}

/// Refuses a path on another machine (`\\server\share`, `//server/share`): looking at it would
/// make Windows contact that machine with the user's credentials.
pub fn not_network(path: &str) -> Result<()> {
    let p = path.trim_start();
    if p.chars().take(2).filter(|c| matches!(c, '/' | '\\')).count() == 2 {
        bail!("not an attachment of this project");
    }
    Ok(())
}

/// Every path is a file in the group's attachments folder (a message from a paired computer).
pub fn check_own(paths: &[String], cwd: &Path) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let dir = dir(cwd).canonicalize().map_err(|_| anyhow::anyhow!("not an attachment of this project"))?;
    for p in paths {
        not_network(p)?;
        let ok = Path::new(p).canonicalize().is_ok_and(|c| c.starts_with(&dir) && c.is_file());
        if !ok {
            bail!("not an attachment of this project: {p}");
        }
    }
    Ok(())
}

/// Resolve file links before the CLI posts anything. The caller's directory can differ from
/// both the group folder and the directory containing a message draft passed with --file.
pub fn caller_links(text: &str, cwd: &Path) -> Result<String> {
    rewrite_links(text, |target| {
        let Some(file) = local_file(target, cwd) else { return Ok(None) };
        let file = std::path::absolute(file).with_context(|| format!("resolving linked file {target:?}"))?;
        let meta = std::fs::metadata(&file)
            .with_context(|| format!("reading linked file {target:?} at {}", file.display()))?;
        if !meta.is_file() {
            bail!("linked path {target:?} is not a file: {}", file.display());
        }
        let path = file.to_str().context("linked file path is not UTF-8")?;
        #[cfg(windows)]
        let path = path.replace('\\', "/");
        // Angle delimiters keep spaces and parentheses in the absolute path inside one link.
        Ok(Some(format!(
            "<{}>",
            path.replace('&', "&amp;").replace('\\', "\\\\").replace('<', "\\<").replace('>', "\\>")
        )))
    })
}

fn save_copy_with(from: &Path, dir: &Path, mut next_name: impl FnMut() -> String) -> Result<String> {
    std::fs::create_dir_all(dir)?;
    let (mut dst, mut temp) = tempfile::NamedTempFile::new_in(dir)?.into_parts();
    let mut src = std::fs::File::open(from).with_context(|| format!("opening {}", from.display()))?;
    std::io::copy(&mut src, &mut dst).with_context(|| format!("copying {}", from.display()))?;
    drop(dst);
    loop {
        let name = next_name();
        let path = dir.join(&name);
        match temp.persist_noclobber(&path) {
            Ok(()) => return Ok(name),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = e.path;
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
            Err(e) => return Err(e.error).with_context(|| format!("publishing {}", from.display())),
        }
    }
}

/// Copy linked local files into the group. API callers can also submit ordinary prose with
/// unresolved links, so only existing files are embedded here.
pub fn embed(text: &str, cwd: &Path) -> Result<String> {
    rewrite_links(text, |target| {
        let Some(file) = local_file(target, cwd).and_then(|p| p.canonicalize().ok()).filter(|p| p.is_file()) else {
            return Ok(None);
        };
        let dir = dir(cwd);
        std::fs::create_dir_all(&dir)?;
        let original = file.file_name().context("linked file has no name")?.to_string_lossy();
        let name = if file.parent() == Some(dir.canonicalize()?.as_path()) {
            original.into_owned()
        } else {
            save_copy_with(&file, &dir, || stored_name(&original))?
        };
        Ok(Some(format!("attachment:{name}")))
    })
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
        let net_err = format!("{:#}", not_network("//server/share/x").unwrap_err());
        assert_eq!(net_err, "not an attachment of this project");
        let _ = std::fs::remove_dir_all(cwd);
    }

    #[test]
    fn cli_links_use_the_callers_directory_before_embedding_in_the_group() {
        let root = std::env::temp_dir().join(format!("quattro-link-base-{}", std::process::id()));
        let caller = root.join("caller with spaces");
        let group = root.join("group");
        for dir in [&caller, &group] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(caller.join("pic(1).png"), b"caller").unwrap();
        std::fs::write(group.join("pic(1).png"), b"group").unwrap();
        std::fs::write(caller.join("my notes.md"), b"notes").unwrap();
        let text = r#"[![pic](pic(1).png)](<my notes.md> "notes title")"#;
        let resolved = caller_links(text, &caller).unwrap();
        let posted = embed(&resolved, &group).unwrap();
        let names = linked_names(&posted);
        assert_eq!(names.len(), 2, "{posted}");
        assert_eq!(std::fs::read(named(&group, &names[0]).unwrap()).unwrap(), b"caller");
        assert_eq!(std::fs::read(named(&group, &names[1]).unwrap()).unwrap(), b"notes");
        assert!(posted.ends_with(r#" "notes title")"#));
        for src in ["[file](missing.txt)", "![image](missing.txt)"] {
            let error = format!("{:#}", caller_links(src, &caller).unwrap_err());
            assert!(error.contains("missing.txt") && error.contains("caller with spaces"), "{error}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn same_named_links_and_forced_collisions_keep_every_file() {
        let cwd = std::env::temp_dir().join(format!("quattro-attach-collide-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&cwd);
        std::fs::create_dir_all(cwd.join("before")).unwrap();
        std::fs::create_dir_all(cwd.join("after")).unwrap();
        std::fs::create_dir_all(dir(&cwd)).unwrap();

        // Forced deterministic collision: existing file is never overwritten.
        let existing = dir(&cwd).join("20261227-000000000-shot.png");
        std::fs::write(&existing, b"existing").unwrap();
        let incoming = cwd.join("incoming.png");
        std::fs::write(&incoming, b"incoming").unwrap();
        let mut names = ["20261227-000000000-shot.png", "20261227-000000001-shot.png"].into_iter();
        let saved = save_copy_with(&incoming, &dir(&cwd), || names.next().unwrap().to_owned()).unwrap();
        assert_eq!(saved, "20261227-000000001-shot.png");
        assert_eq!(std::fs::read(&existing).unwrap(), b"existing");
        assert_eq!(std::fs::read(named(&cwd, &saved).unwrap()).unwrap(), b"incoming");

        // Same basename across folders and distinct names that sanitize identically in one message.
        std::fs::write(cwd.join("before/shot.png"), b"before").unwrap();
        std::fs::write(cwd.join("after/shot.png"), b"after").unwrap();
        std::fs::write(cwd.join("a+b.txt"), b"plus").unwrap();
        std::fs::write(cwd.join("a@b.txt"), b"at").unwrap();
        let out = embed("![b](before/shot.png) ![a](after/shot.png) [p](a+b.txt) [m](a@b.txt)", &cwd).unwrap();
        let kept = linked_names(&out);
        assert_eq!(kept.len(), 4, "{out}");
        let unique: std::collections::HashSet<&str> = kept.iter().map(String::as_str).collect();
        assert_eq!(unique.len(), 4, "{kept:?}");
        assert_eq!(std::fs::read(named(&cwd, &kept[0]).unwrap()).unwrap(), b"before");
        assert_eq!(std::fs::read(named(&cwd, &kept[1]).unwrap()).unwrap(), b"after");
        assert_eq!(std::fs::read(named(&cwd, &kept[2]).unwrap()).unwrap(), b"plus");
        assert_eq!(std::fs::read(named(&cwd, &kept[3]).unwrap()).unwrap(), b"at");
        assert_eq!(display_name(Path::new(&kept[0])), "shot.png");
        assert_eq!(display_name(Path::new(&kept[1])), "shot.png");
        assert_eq!(display_name(Path::new(&kept[2])), "a_b.txt");
        assert_eq!(display_name(Path::new(&kept[3])), "a_b.txt");

        // Concurrent posts sharing one project folder at the same instant.
        for i in 0..4 {
            std::fs::create_dir_all(cwd.join(format!("t{i}"))).unwrap();
            std::fs::write(cwd.join(format!("t{i}/report.txt")), format!("thread-{i}")).unwrap();
        }
        let barrier = std::sync::Barrier::new(4);
        let results: Vec<(usize, String)> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..4)
                .map(|i| {
                    let (cwd, barrier) = (&cwd, &barrier);
                    s.spawn(move || {
                        barrier.wait();
                        let text = embed(&format!("[r](t{i}/report.txt)"), cwd).unwrap();
                        (i, linked_names(&text).remove(0))
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        let concurrent_names: std::collections::HashSet<&str> = results.iter().map(|(_, n)| n.as_str()).collect();
        assert_eq!(concurrent_names.len(), 4, "{results:?}");
        for (i, name) in results {
            assert_eq!(std::fs::read_to_string(named(&cwd, &name).unwrap()).unwrap(), format!("thread-{i}"));
        }

        let _ = std::fs::remove_dir_all(&cwd);
    }

    #[test]
    fn non_file_links_and_markdown_examples_stay_verbatim() {
        let text = concat!(
            "[web](https://example.org/x) [mail](mailto:dev@example.org) [section](#top) ",
            "[kept](attachment:kept.png) [another site](//example.org/path)\n",
            "`![example](missing.png)` and ``inline ` [x](missing) ``\n\n",
            "```markdown\n![x](attachment:example.png)\n```\n",
            "~~~\n[x](missing.txt)\n~~~\n\n    ![x](missing.png)\n",
        );
        assert_eq!(caller_links(text, Path::new(".")).unwrap(), text);
        assert_eq!(linked_names(text), ["kept.png"]);
    }
}
