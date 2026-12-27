//! A group's library: named documents the boss and every member keep for the group (decisions,
//! rules, taste, machine notes, reference files). Plain files under
//! `<home>/groups/<group id>/library/`; a name is the path inside it (`rules/taste.md`).
//!
//! A Markdown document starts with a short header the library keeps up to date:
//!
//! ```text
//! ---
//! summary: one line on what it holds
//! by: who changed it last
//! ---
//! ```
//!
//! A document without one (a file the boss dropped in) is summed up by its first line. Every
//! change keeps the previous file under `.versions/<name>/<stamp>`, so nothing is lost.

use std::io::{BufRead, BufReader, Read as _, Seek, Write as _};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::coded::coded;

pub mod batch;

/// A text document's body is returned (and searched) up to this size (larger ones: `raw`).
const MAX_TEXT: u64 = 512 * 1024;
/// How much of a document is read to sum it up (its header and first line are at the start): the
/// index is read on every member's wake-up.
const HEAD: usize = 64 * 1024;
/// A summary is cut to this many characters (it is shown in every member's wake-up).
const MAX_SUMMARY: usize = 200;

pub const MAX_WRITE: u64 = 64 << 20;

pub fn too_large() -> anyhow::Error {
    coded("library_too_large", json!({}), "Library files can be up to 64 MiB. Send larger files as attachments.")
}

/// Where earlier versions are kept, inside the library.
const VERSIONS: &str = ".versions";

/// The library folder of a group.
pub fn dir(home: &Path, project_id: i64) -> PathBuf {
    home.join("groups").join(project_id.to_string()).join("library")
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Doc {
    /// The path inside the library, with `/`.
    pub name: String,
    pub summary: String,
    /// Who changed it last (the header's `by`), when known.
    pub by: Option<String>,
    /// Last change, as the file's modification time (RFC 3339, local time).
    pub updated_at: String,
    /// Milliseconds since the epoch of `updated_at` (what "changed since" compares).
    #[serde(skip, default)]
    pub updated_ms: i64,
    pub size: u64,
}

#[derive(Serialize)]
pub struct Read {
    #[serde(flatten)]
    pub doc: Doc,
    /// The file on disk (members may read it with their own tools).
    pub path: String,
    /// The body (header left out); `None` when the file is not text or too large.
    pub text: Option<String>,
    /// Larger than a body is returned: `text` is `None` for that, not because it is not text.
    pub too_large: bool,
}

#[derive(Serialize)]
pub struct Version {
    /// Pass it to restore.
    pub id: String,
    pub saved_at: String,
    pub size: u64,
}

#[derive(Serialize)]
pub struct Hit {
    pub doc: Doc,
    /// The lines that mention it, with their line numbers (1-based, in the body).
    pub lines: Vec<(usize, String)>,
}

/// How a write treats a name already in use.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    /// A new document: refused if the name is taken (so nobody overwrites a doc they did not know of).
    Add,
    /// A change to an existing one: refused if there is none.
    Update,
    /// Either (the app's editor saving).
    Put,
}

impl Mode {
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "add" => Ok(Self::Add),
            "update" => Ok(Self::Update),
            "put" | "" => Ok(Self::Put),
            other => anyhow::bail!("unknown mode {other:?} (add, update, put)"),
        }
    }
}

/// What a change did, for the chat notice.
#[derive(Debug, PartialEq)]
pub enum Change {
    Added,
    Updated,
    /// The same bytes as stored: nothing written.
    Same,
}

fn bad_name(name: &str) -> anyhow::Error {
    coded(
        "library_bad_name",
        json!({ "name": name }),
        format!("{name:?} is not a library name: a relative path like rules/taste.md (no `..`, no leading dots)"),
    )
}

fn not_found(name: &str) -> anyhow::Error {
    coded(
        "library_not_found",
        json!({ "name": name }),
        format!("no library document {name:?} (`quattro lib` lists them)"),
    )
}

/// Validates a library name (relative, plain segments only) without adding `.md`.
fn clean(name: &str) -> Result<String> {
    let t = name.trim().replace('\\', "/");
    let t = t.trim_matches('/');
    let segments: Vec<&str> = t.split('/').filter(|s| !s.is_empty()).collect();
    let ok = !segments.is_empty()
        && segments.iter().all(|s| {
            !s.starts_with('.')
                && !s.ends_with([' ', '.'])
                && !s.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c))
        });
    if !ok {
        return Err(bad_name(name));
    }
    Ok(segments.join("/"))
}

fn with_md(name: &str) -> Option<String> {
    (!name.rsplit('/').next().is_some_and(|s| s.contains('.'))).then(|| format!("{name}.md"))
}

/// A name as written by people (`rules/taste`, `\rules\taste.md`) made the stored one
/// (`rules/taste.md`): relative, plain segments only, `.md` when it has no extension.
pub fn normalize(name: &str) -> Result<String> {
    let name = clean(name)?;
    Ok(with_md(&name).unwrap_or(name))
}

/// The file of an already-cleaned name (checked again: nothing reaches outside the library).
fn exact_path(root: &Path, clean_name: &str) -> Result<PathBuf> {
    let rel = Path::new(clean_name);
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(bad_name(clean_name));
    }
    Ok(root.join(rel))
}

/// Resolves an existing document by exact name first, using the `.md` shorthand only when no
/// exact file exists.
fn resolve_existing(root: &Path, name: &str) -> Result<(String, PathBuf)> {
    let exact = clean(name)?;
    let path = exact_path(root, &exact)?;
    if path.is_file() {
        return Ok((exact, path));
    }
    if let Some(md) = with_md(&exact) {
        let md_path = exact_path(root, &md)?;
        if md_path.is_file() {
            return Ok((md, md_path));
        }
    }
    Err(not_found(name))
}

/// Whether `name` itself has saved version files (ignoring child folders of documents under `name/`).
fn has_versions(root: &Path, name: &str) -> bool {
    std::fs::read_dir(versions_dir(root, name))
        .ok()
        .is_some_and(|entries| entries.flatten().any(|e| e.metadata().ok().is_some_and(|m| m.is_file())))
}

/// Resolves a document for version history: exact name when the file or its own saved versions
/// exist, otherwise the `.md` shorthand.
fn resolve_history(root: &Path, name: &str) -> Result<String> {
    let exact = clean(name)?;
    if exact_path(root, &exact)?.is_file() || has_versions(root, &exact) {
        return Ok(exact);
    }
    Ok(with_md(&exact).unwrap_or(exact))
}

fn is_markdown(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md")
}

/// A Markdown file's header (`key: value` lines between `---` lines) and body.
fn split(text: &str) -> (Vec<(String, String)>, &str) {
    let Some(rest) = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n")) else {
        return (vec![], text);
    };
    let mut fields = vec![];
    let mut at = 0;
    for line in rest.split_inclusive('\n') {
        at += line.len();
        let l = line.trim_end();
        if l == "---" {
            return (fields, rest.split_at(at).1);
        }
        match l.split_once(':') {
            Some((k, v)) => fields.push((k.trim().to_string(), v.trim().to_string())),
            // not a header after all
            None => return (vec![], text),
        }
    }
    (vec![], text)
}

fn field<'a>(fields: &'a [(String, String)], key: &str) -> Option<&'a str> {
    fields.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str()).filter(|v| !v.is_empty())
}

/// The first line with words in it, without Markdown heading marks.
fn first_line(body: &str) -> String {
    body.lines().map(|l| l.trim().trim_start_matches('#').trim()).find(|l| !l.is_empty()).unwrap_or("").to_string()
}

fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn modified(meta: &std::fs::Metadata) -> (String, i64) {
    let t = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let local: chrono::DateTime<chrono::Local> = t.into();
    (local.to_rfc3339_opts(chrono::SecondsFormat::Secs, false), local.timestamp_millis())
}

/// A document's entry, from its file.
fn doc(root: &Path, path: &Path) -> Result<Doc> {
    let meta = std::fs::metadata(path)?;
    let name = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
    let (updated_at, updated_ms) = modified(&meta);
    let (summary, by) = match head(path) {
        Some(t) if is_markdown(&name) => {
            let (fields, body) = split(&t);
            let summary = field(&fields, "summary").map_or_else(|| first_line(body), String::from);
            (summary, field(&fields, "by").map(String::from))
        }
        Some(t) => (first_line(&t), None),
        None => (String::new(), None),
    };
    let mut summary = one_line(&summary);
    if summary.chars().count() > MAX_SUMMARY {
        summary = summary.chars().take(MAX_SUMMARY - 1).collect::<String>() + "…";
    }
    Ok(Doc { name, summary, by, updated_at, updated_ms, size: meta.len() })
}

/// The start of a text file ([`HEAD`] bytes at most); `None` when it is not text.
fn head(path: &Path) -> Option<String> {
    use std::io::Read as _;
    let mut buf = vec![];
    std::fs::File::open(path).ok()?.take(HEAD as u64).read_to_end(&mut buf).ok()?;
    let text = match std::str::from_utf8(&buf) {
        Ok(t) => t,
        // cut inside a character at the end: what comes before it
        Err(e) if e.error_len().is_none() => std::str::from_utf8(&buf[..e.valid_up_to()]).ok()?,
        Err(_) => return None,
    };
    (!text.contains('\0')).then(|| text.to_string())
}

/// Every document, by name (the versions folder and hidden files left out).
pub fn index(root: &Path) -> Result<Vec<Doc>> {
    let mut out = vec![];
    if root.is_dir() {
        walk(root, root, &mut out)?;
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<Doc>) -> Result<()> {
    for e in std::fs::read_dir(dir).with_context(|| format!("reading {}", dir.display()))?.flatten() {
        if e.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_dir() {
            walk(root, &e.path(), out)?;
        } else if kind.is_file() {
            out.push(doc(root, &e.path())?);
        }
    }
    Ok(())
}

/// A document with its body.
pub fn read(root: &Path, name: &str) -> Result<Read> {
    let (_, path) = resolve_existing(root, name)?;
    let d = doc(root, &path)?;
    let text = (d.size <= MAX_TEXT)
        .then(|| std::fs::read(&path).ok().and_then(|b| String::from_utf8(b).ok()))
        .flatten()
        .filter(|t| !t.contains('\0'))
        .map(|t| if is_markdown(&d.name) { split(&t).1.to_string() } else { t });
    let too_large = d.size > MAX_TEXT;
    Ok(Read { doc: d, path: path.to_string_lossy().replace('\\', "/"), text, too_large })
}

/// A document's file as stored (header included), for downloads.
pub fn path(root: &Path, name: &str) -> Result<PathBuf> {
    Ok(resolve_existing(root, name)?.1)
}

/// The folder a document's earlier versions are kept in.
fn versions_dir(root: &Path, name: &str) -> PathBuf {
    root.join(VERSIONS).join(name)
}

fn version_path(root: &Path, name: &str) -> PathBuf {
    let dir = versions_dir(root, name);
    let ext = Path::new(name).extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let named = || dir.join(format!("{}{ext}", chrono::Local::now().format("%Y%m%d-%H%M%S%3f")));
    let mut to = named();
    // two changes in the same millisecond: the names are the order, so the later one takes a later name
    while to.exists() {
        std::thread::sleep(std::time::Duration::from_millis(1));
        to = named();
    }
    to
}

/// Keeps the current file as a version, moving it on removal and copying it on update.
fn keep(root: &Path, name: &str, path: &Path, take: bool) -> Result<()> {
    let to = version_path(root, name);
    std::fs::create_dir_all(to.parent().context("missing version directory")?)?;
    if take {
        std::fs::rename(path, &to)?;
    } else {
        std::fs::copy(path, &to)?;
    }
    Ok(())
}

/// Marks a document as written just now, its text as it is.
pub fn touch(root: &Path, name: &str) -> Result<Doc> {
    let (_, path) = resolve_existing(root, name)?;
    std::fs::File::options().append(true).open(&path)?.set_modified(SystemTime::now())?;
    doc(root, &path)
}

/// Writes a document. For Markdown, `body` is the text below the header and the header is
/// written from `summary` (kept from the current file when `None`) and `by`; `body: None` keeps
/// the current body (a new summary only). Other files are stored as given.
pub fn write(
    root: &Path,
    name: &str,
    body: Option<tempfile::TempPath>,
    summary: Option<&str>,
    by: &str,
    mode: Mode,
) -> Result<(Doc, Change)> {
    let exact = clean(name)?;
    let resolved = if exact_path(root, &exact)?.is_file() { exact } else { with_md(&exact).unwrap_or(exact) };
    write_resolved(root, &resolved, body, summary, by, mode)
}

fn write_resolved(
    root: &Path,
    name: &str,
    body: Option<tempfile::TempPath>,
    summary: Option<&str>,
    by: &str,
    mode: Mode,
) -> Result<(Doc, Change)> {
    let path = exact_path(root, name)?;
    let exists = path.is_file();
    match mode {
        Mode::Add if exists => {
            return Err(coded(
                "library_exists",
                json!({ "name": name }),
                format!("{name} is already in the library: read it, then `quattro lib update` it"),
            ));
        }
        Mode::Update if !exists => return Err(not_found(name)),
        _ => {}
    }
    if path.is_dir() {
        return Err(bad_name(name));
    }
    let parent = path.parent().context("missing document folder")?;
    std::fs::create_dir_all(parent)?;
    let staged = if is_markdown(name) {
        let mut current = if exists { Some(BufReader::new(std::fs::File::open(&path)?)) } else { None };
        let fields = match &mut current {
            Some(r) => read_header(r)?,
            None => vec![],
        };
        let summary = summary.map(one_line).filter(|s| !s.is_empty());
        let summary = summary.or_else(|| field(&fields, "summary").map(String::from));
        let Some(summary) = summary else {
            return Err(coded(
                "library_summary_missing",
                json!({ "name": name }),
                "a library document needs a summary: one line on what it holds (--summary)",
            ));
        };
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        writeln!(staged, "---\nsummary: {summary}\nby: {by}")?;
        for (k, v) in fields.iter().filter(|(k, _)| k != "summary" && k != "by") {
            writeln!(staged, "{k}: {v}")?;
        }
        writeln!(staged, "---")?;
        if let Some(body) = body {
            copy_markdown(std::fs::File::open(&body)?, &mut staged)?;
        } else if let Some(current) = current {
            copy_markdown(current, &mut staged)?;
        }
        staged.into_temp_path()
    } else {
        body.with_context(|| format!("{name}: only a Markdown document has a summary to change"))?
    };
    if exists {
        if same_file(&path, &staged)? {
            return Ok((doc(root, &path)?, Change::Same));
        }
        keep(root, name, &path, false)?;
    }
    staged.persist(&path)?;
    Ok((doc(root, &path)?, if exists { Change::Updated } else { Change::Added }))
}

/// Read just the previous Markdown header. If it is absent or malformed the whole file is the body.
fn read_header(r: &mut BufReader<std::fs::File>) -> Result<Vec<(String, String)>> {
    let first = r.fill_buf()?;
    let header = if first.starts_with(b"---\r\n") {
        5
    } else if first.starts_with(b"---\n") {
        4
    } else {
        return Ok(vec![]);
    };
    r.consume(header);
    let mut prefix = r.by_ref().take(MAX_TEXT - header as u64);
    let mut fields = vec![];
    let mut line = Vec::new();
    loop {
        line.clear();
        if prefix.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        let text = String::from_utf8_lossy(&line);
        let text = text.trim_end();
        if text == "---" {
            return Ok(fields);
        }
        let Some((key, value)) = text.split_once(':') else { break };
        fields.push((key.trim().to_owned(), value.trim().to_owned()));
    }
    r.rewind()?;
    Ok(vec![])
}

/// Validate UTF-8 across chunk boundaries, dropping only leading blank lines as before.
fn copy_markdown(mut input: impl std::io::Read, out: &mut impl std::io::Write) -> Result<()> {
    let mut buf = [0u8; 64 * 1024];
    let mut carry = 0;
    let mut start = true;
    let mut size = 0u64;
    loop {
        let n = input.read(&mut buf[carry..])?;
        size += n as u64;
        if size > MAX_WRITE {
            return Err(too_large());
        }
        let total = carry + n;
        let valid = match std::str::from_utf8(&buf[..total]) {
            Ok(_) => total,
            Err(e) if e.error_len().is_none() && n != 0 => e.valid_up_to(),
            Err(e) => return Err(e).context("a Markdown document must be UTF-8 text"),
        };
        let bytes = &buf[..valid];
        let bytes = if start {
            &bytes[bytes.iter().position(|b| !matches!(b, b'\r' | b'\n')).unwrap_or(bytes.len())..]
        } else {
            bytes
        };
        if !bytes.is_empty() {
            out.write_all(bytes)?;
            start = false;
        }
        if n == 0 {
            return Ok(());
        }
        buf.copy_within(valid..total, 0);
        carry = total - valid;
    }
}

fn same_file(a: &Path, b: &Path) -> Result<bool> {
    let (mut a, mut b) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    if a.metadata()?.len() != b.metadata()?.len() {
        return Ok(false);
    }
    let (mut x, mut y) = ([0; 32 * 1024], [0; 32 * 1024]);
    loop {
        let n = a.read(&mut x)?;
        if n == 0 {
            return Ok(true);
        }
        b.read_exact(&mut y[..n])?;
        if x[..n] != y[..n] {
            return Ok(false);
        }
    }
}

/// Removes a document; it stays restorable among its versions.
pub fn remove(root: &Path, name: &str) -> Result<Doc> {
    let (name, path) = resolve_existing(root, name)?;
    let d = doc(root, &path)?;
    keep(root, &name, &path, true)?;
    // folders left empty go too
    let mut dir = path.parent().map(Path::to_path_buf);
    while let Some(d) = dir.filter(|d| d != root) {
        if std::fs::remove_dir(&d).is_err() {
            break;
        }
        dir = d.parent().map(Path::to_path_buf);
    }
    Ok(d)
}

/// A document's earlier versions, newest first.
pub fn versions(root: &Path, name: &str) -> Result<Vec<Version>> {
    let name = resolve_history(root, name)?;
    let dir = versions_dir(root, &name);
    let mut out: Vec<Version> = match std::fs::read_dir(&dir) {
        Ok(entries) => entries
            .flatten()
            .filter_map(|e| {
                let meta = e.metadata().ok().filter(std::fs::Metadata::is_file)?;
                Some(Version {
                    id: e.file_name().to_string_lossy().into_owned(),
                    saved_at: modified(&meta).0,
                    size: meta.len(),
                })
            })
            .collect(),
        Err(_) => vec![],
    };
    out.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(out)
}

/// Puts an earlier version back (the current one, if any, is kept as a version first).
pub fn restore(root: &Path, name: &str, version: &str, by: &str) -> Result<(Doc, Change)> {
    let name = resolve_history(root, name)?;
    if version.is_empty() || version.contains(['/', '\\']) || version.starts_with('.') {
        return Err(anyhow::anyhow!("not a version of {name}"));
    }
    let from = versions_dir(root, &name).join(version);
    let mut src =
        BufReader::new(std::fs::File::open(&from).with_context(|| format!("no version {version} of {name}"))?);
    let mut summary = None;
    if is_markdown(&name) {
        let fields = read_header(&mut src)?;
        summary = field(&fields, "summary").map(String::from);
        if summary.is_none() {
            let offset = src.stream_position()?;
            let mut prefix = Vec::new();
            src.by_ref().take(MAX_TEXT).read_to_end(&mut prefix)?;
            let first = first_line(&String::from_utf8_lossy(&prefix));
            if !first.is_empty() {
                summary = Some(first);
            }
            src.seek(std::io::SeekFrom::Start(offset))?;
            summary.get_or_insert_with(|| name.clone());
        }
    }
    let mut tmp = tempfile::NamedTempFile::new_in(root)?;
    if std::io::copy(&mut src.take(MAX_WRITE + 1), &mut tmp)? > MAX_WRITE {
        return Err(too_large());
    }
    write_resolved(root, &name, Some(tmp.into_temp_path()), summary.as_deref(), by, Mode::Put)
}

/// Documents that mention all of `words` (any case), in their name, summary or text.
pub fn search(root: &Path, words: &str) -> Result<Vec<Hit>> {
    let words: Vec<String> = words.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        anyhow::bail!("search for what?");
    }
    let mut out = vec![];
    for d in index(root)? {
        let text = read(root, &d.name)?.text.unwrap_or_default();
        let all = format!("{}\n{}\n{text}", d.name, d.summary).to_lowercase();
        if !words.iter().all(|w| all.contains(w.as_str())) {
            continue;
        }
        let lines = text
            .lines()
            .enumerate()
            .filter(|(_, l)| {
                let l = l.to_lowercase();
                words.iter().any(|w| l.contains(w.as_str()))
            })
            .map(|(i, l)| (i + 1, l.trim().to_string()))
            .collect();
        out.push(Hit { doc: d, lines });
    }
    Ok(out)
}

/// One line per document: `- name: summary (by, 12-11 11:40)`.
pub fn format_doc(d: &Doc) -> String {
    let when = d.updated_at.get(5..16).unwrap_or("").replace('T', " ");
    let who = d.by.as_deref().map(|b| format!("{b}, ")).unwrap_or_default();
    let summary = if d.summary.is_empty() { String::new() } else { format!(": {}", d.summary) };
    format!("- {}{summary} ({who}{when})", d.name)
}

#[cfg(test)]
pub(crate) fn test_body(root: &Path, bytes: &[u8]) -> tempfile::TempPath {
    std::fs::create_dir_all(root).unwrap();
    let mut f = tempfile::NamedTempFile::new_in(root).unwrap();
    f.write_all(bytes).unwrap();
    f.into_temp_path()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(
        root: &Path,
        name: &str,
        body: Option<&[u8]>,
        summary: Option<&str>,
        by: &str,
        mode: Mode,
    ) -> Result<(Doc, Change)> {
        super::write(root, name, body.map(|b| test_body(root, b)), summary, by, mode)
    }

    fn root(tag: &str) -> PathBuf {
        let r = std::env::temp_dir().join(format!("quattro-library-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&r);
        r
    }

    /// An entry reads only the start of a file for its summary, cut short; a body too large to
    /// return says so (it is text all the same).
    #[test]
    fn summaries_are_short_and_large_documents_say_so() {
        let r = root("summary");
        std::fs::create_dir_all(&r).unwrap();
        // one long line (minified JSON): the summary is cut, not the whole file
        std::fs::write(r.join("dump.json"), format!("{{\"a\":\"{}\"}}", "x".repeat(700 * 1024))).unwrap();
        // a document larger than a body is returned, with its header at the start
        let big = format!("---\nsummary: the big log\nby: kai\n---\n{}", "line 中文\n".repeat(80 * 1024));
        std::fs::write(r.join("big.md"), big).unwrap();
        std::fs::write(r.join("blob.bin"), [0u8, 1, 2, 3]).unwrap();
        let docs = index(&r).unwrap();
        let by = |n: &str| docs.iter().find(|d| d.name == n).unwrap().clone();
        assert_eq!(by("dump.json").summary.chars().count(), MAX_SUMMARY);
        assert!(by("dump.json").summary.ends_with('…'));
        assert_eq!((by("big.md").summary.as_str(), by("big.md").by.as_deref()), ("the big log", Some("kai")));
        assert_eq!(by("blob.bin").summary, "");
        let read_big = read(&r, "big.md").unwrap();
        assert!(read_big.text.is_none() && read_big.too_large);
        let read_blob = read(&r, "blob.bin").unwrap();
        assert!(read_blob.text.is_none() && !read_blob.too_large);
        // a start cut inside a character is still text
        let mut cut = "a".repeat(HEAD - 1).into_bytes();
        cut.extend("中".as_bytes());
        std::fs::write(r.join("cut.txt"), cut).unwrap();
        assert!(head(&r.join("cut.txt")).is_some_and(|t| t.len() == HEAD - 1));
        let _ = std::fs::remove_dir_all(&r);
    }

    #[test]
    fn names_stay_inside_the_library() {
        assert_eq!(normalize("rules/taste").unwrap(), "rules/taste.md");
        assert_eq!(normalize(" \\machines\\mac.md ").unwrap(), "machines/mac.md");
        assert_eq!(normalize("shots/ui.png").unwrap(), "shots/ui.png");
        for bad in ["", "/", "../x", "a/../b", ".versions/x", "a/.hidden", "C:/x", "a/b.", "x?"] {
            assert!(normalize(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn streamed_markdown_preserves_split_utf8_and_rejects_partial_text_before_versioning() {
        let root = tempfile::tempdir().unwrap();
        let mut body = vec![b'a'; (64 << 10) - 1];
        body.extend_from_slice("🍜".as_bytes());
        write(root.path(), "text", Some(&body), Some("test"), "boss", Mode::Add).unwrap();
        let stored = std::fs::read(root.path().join("text.md")).unwrap();
        assert!(stored.ends_with(&body));
        body.pop();
        assert!(write(root.path(), "text", Some(&body), None, "boss", Mode::Update).is_err());
        assert_eq!(std::fs::read(root.path().join("text.md")).unwrap(), stored);
        assert!(versions(root.path(), "text").unwrap().is_empty());
    }

    #[test]
    fn documents_keep_their_summary_and_every_version() {
        let r = root("docs");
        let (d, c) =
            write(&r, "rules/taste", Some("Soft, flat.\n".as_bytes()), Some("the boss's taste"), "lead", Mode::Add)
                .unwrap();
        assert_eq!(
            (d.name.as_str(), d.summary.as_str(), d.by.as_deref(), c),
            ("rules/taste.md", "the boss's taste", Some("lead"), Change::Added)
        );
        // a second add of the same name is refused; a summary is needed for a new doc
        assert!(write(&r, "rules/taste.md", Some(b"x"), Some("s"), "otto", Mode::Add).is_err());
        assert!(write(&r, "rules/other", Some(b"x"), None, "otto", Mode::Add).is_err());
        assert!(write(&r, "rules/none", Some(b"x"), Some("s"), "otto", Mode::Update).is_err());

        // a new body keeps the summary; a new summary keeps the body
        let (d, c) =
            write(&r, "rules/taste", Some("Soft, flat, cool.\n".as_bytes()), None, "otto", Mode::Update).unwrap();
        assert_eq!((d.summary.as_str(), d.by.as_deref(), c), ("the boss's taste", Some("otto"), Change::Updated));
        write(&r, "rules/taste", None, Some("taste:\nno side bars"), "mira", Mode::Update).unwrap();
        let got = read(&r, "rules/taste").unwrap();
        assert_eq!(got.text.as_deref(), Some("Soft, flat, cool.\n"));
        assert_eq!(got.doc.summary, "taste: no side bars");
        assert_eq!(versions(&r, "rules/taste").unwrap().len(), 2);

        // the first version comes back, the one it replaces is kept
        let first = versions(&r, "rules/taste").unwrap().pop().unwrap().id;
        let (d, _) = restore(&r, "rules/taste", &first, "boss").unwrap();
        assert_eq!((d.summary.as_str(), d.by.as_deref()), ("the boss's taste", Some("boss")));
        assert_eq!(read(&r, "rules/taste").unwrap().text.as_deref(), Some("Soft, flat.\n"));
        assert_eq!(versions(&r, "rules/taste").unwrap().len(), 3);

        // removed: gone from the index (with its empty folder), still among the versions
        remove(&r, "rules/taste").unwrap();
        assert!(index(&r).unwrap().is_empty());
        assert!(!r.join("rules").exists());
        assert_eq!(versions(&r, "rules/taste").unwrap().len(), 4);
        let _ = std::fs::remove_dir_all(r);
    }

    #[test]
    fn files_dropped_in_by_hand_are_listed_and_found() {
        let r = root("hand");
        std::fs::create_dir_all(r.join("machines")).unwrap();
        std::fs::create_dir_all(r.join(".versions")).unwrap();
        std::fs::write(r.join("machines/mac.md"), "# Reaching the Mac\n\nssh over the LAN, port 22\n").unwrap();
        std::fs::write(r.join("notes.txt"), "first line\nSSH keys live elsewhere\n").unwrap();
        std::fs::write(r.join("shot.png"), [0u8, 159, 146, 150]).unwrap();
        std::fs::write(r.join(".hidden"), "x").unwrap();
        let names: Vec<String> = index(&r).unwrap().into_iter().map(|d| format!("{}={}", d.name, d.summary)).collect();
        assert_eq!(names, ["machines/mac.md=Reaching the Mac", "notes.txt=first line", "shot.png="]);
        assert_eq!(read(&r, "shot.png").unwrap().text, None);

        let hits = search(&r, "ssh").unwrap();
        let found: Vec<(&str, Vec<usize>)> =
            hits.iter().map(|h| (h.doc.name.as_str(), h.lines.iter().map(|l| l.0).collect())).collect();
        assert_eq!(found, [("machines/mac.md", vec![3]), ("notes.txt", vec![2])]);
        assert_eq!(search(&r, "ssh port").unwrap().len(), 1);

        // a header written by hand keeps its other fields
        write(&r, "machines/mac", Some(b"ssh mac\n"), Some("the Mac"), "kai", Mode::Put).unwrap();
        std::fs::write(r.join("machines/mac.md"), "---\nsummary: the Mac\ntags: infra\n---\nssh mac\n").unwrap();
        write(&r, "machines/mac", Some(b"ssh mac -p 2222\n"), None, "kai", Mode::Update).unwrap();
        let stored = std::fs::read_to_string(r.join("machines/mac.md")).unwrap();
        assert_eq!(stored, "---\nsummary: the Mac\nby: kai\ntags: infra\n---\nssh mac -p 2222\n");
        let _ = std::fs::remove_dir_all(r);
    }

    #[test]
    #[expect(
        clippy::cognitive_complexity,
        reason = "exercise both siblings in the same directory so a collision cannot pass unnoticed"
    )]
    fn extensionless_files_are_searched_and_kept_apart_from_markdown_siblings() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();

        // A lone extensionless file dropped into the library must be searchable and readable.
        std::fs::write(r.join("LICENSE"), "MIT License\nPermission is hereby granted\n").unwrap();
        let hits = search(r, "granted").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].doc.name, "LICENSE");
        assert_eq!(hits[0].lines, vec![(2, "Permission is hereby granted".into())]);
        assert_eq!(read(r, "LICENSE").unwrap().text.as_deref(), Some("MIT License\nPermission is hereby granted\n"));
        assert_eq!(path(r, "LICENSE").unwrap(), r.join("LICENSE"));
        assert_eq!(touch(r, "LICENSE").unwrap().name, "LICENSE");

        // With both LICENSE and LICENSE.md present, each is searched, read, updated, versioned,
        // removed and restored under its own name without affecting the other.
        write(
            r,
            "LICENSE.md",
            Some(b"Notes on licensing\nGranted for internal use\n"),
            Some("license notes"),
            "kai",
            Mode::Add,
        )
        .unwrap();
        let hits = search(r, "granted").unwrap();
        let names: Vec<&str> = hits.iter().map(|h| h.doc.name.as_str()).collect();
        assert_eq!(names, ["LICENSE", "LICENSE.md"]);
        assert_eq!(read(r, "LICENSE").unwrap().doc.name, "LICENSE");
        assert_eq!(read(r, "LICENSE").unwrap().text.as_deref(), Some("MIT License\nPermission is hereby granted\n"));
        assert_eq!(read(r, "LICENSE.md").unwrap().doc.name, "LICENSE.md");
        assert_eq!(
            read(r, "LICENSE.md").unwrap().text.as_deref(),
            Some("Notes on licensing\nGranted for internal use\n")
        );
        assert_eq!(path(r, "LICENSE").unwrap(), r.join("LICENSE"));
        assert_eq!(path(r, "LICENSE.md").unwrap(), r.join("LICENSE.md"));

        write(r, "LICENSE", Some(b"Apache 2.0\n"), None, "boss", Mode::Update).unwrap();
        assert_eq!(read(r, "LICENSE").unwrap().text.as_deref(), Some("Apache 2.0\n"));
        assert_eq!(
            read(r, "LICENSE.md").unwrap().text.as_deref(),
            Some("Notes on licensing\nGranted for internal use\n")
        );
        assert_eq!(versions(r, "LICENSE").unwrap().len(), 1);
        assert_eq!(versions(r, "LICENSE.md").unwrap().len(), 0);

        let removed = remove(r, "LICENSE").unwrap();
        assert_eq!(removed.name, "LICENSE");
        assert!(!r.join("LICENSE").exists());
        assert!(r.join("LICENSE.md").is_file(), "removing LICENSE must keep LICENSE.md");
        let archived = versions(r, "LICENSE").unwrap();
        assert_eq!(archived.len(), 2, "removed LICENSE keeps its own history even while LICENSE.md exists");
        let original = &archived[1].id;
        let (restored, _) = restore(r, "LICENSE", original, "boss").unwrap();
        assert_eq!(restored.name, "LICENSE");
        assert_eq!(read(r, "LICENSE").unwrap().text.as_deref(), Some("MIT License\nPermission is hereby granted\n"));
        assert_eq!(
            read(r, "LICENSE.md").unwrap().text.as_deref(),
            Some("Notes on licensing\nGranted for internal use\n")
        );

        // Once neither LICENSE nor its version files exist, the .md shorthand still resolves to LICENSE.md.
        remove(r, "LICENSE").unwrap();
        std::fs::remove_dir_all(versions_dir(r, "LICENSE")).unwrap();
        assert_eq!(read(r, "LICENSE").unwrap().doc.name, "LICENSE.md");

        // A child folder in .versions/ (e.g. .versions/rules/taste.md) must not shadow rules.md history.
        write(r, "rules/taste.md", Some(b"v1\n"), Some("taste"), "kai", Mode::Add).unwrap();
        remove(r, "rules/taste.md").unwrap();
        write(r, "rules.md", Some(b"root v1\n"), Some("rules"), "kai", Mode::Add).unwrap();
        write(r, "rules.md", Some(b"root v2\n"), None, "kai", Mode::Update).unwrap();
        assert_eq!(versions(r, "rules").unwrap().len(), 1);
    }
}
