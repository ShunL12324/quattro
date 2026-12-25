//! The `quattro` that member sessions find on PATH: a copy of the running daemon's binary in
//! `<home>/cli/`, a folder that is the same for every version. A session started by an older
//! daemon keeps the PATH it was started with; the app replaces the daemon's copy under
//! `<home>/bin/` on an update, so a PATH entry naming that folder would find another version.

use std::path::{Path, PathBuf};

use anyhow::Result;

/// Makes `<home>/cli/<name of exe>` a copy of `exe` (when missing or different) and returns it.
/// The copy in place may be running (a member's `quattro say`): on Windows it is renamed aside
/// (a running executable can be renamed, not replaced) and removed at a later start.
pub fn install(home: &Path, exe: &Path) -> Result<PathBuf> {
    let dir = home.join("cli");
    std::fs::create_dir_all(&dir)?;
    let name = exe.file_name().ok_or_else(|| anyhow::anyhow!("no file name in {}", exe.display()))?;
    let copy = dir.join(name);
    // copies set aside by earlier starts (one still running stays until next time)
    for entry in std::fs::read_dir(&dir)?.flatten() {
        if entry.path().extension().is_some_and(|e| e == "old") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    if same(exe, &copy) {
        return Ok(copy);
    }
    let partial = dir.join("quattro.partial");
    std::fs::copy(exe, &partial)?;
    if cfg!(windows) && copy.exists() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        std::fs::rename(&copy, dir.join(format!("quattro-{nanos}.old")))?;
    }
    std::fs::rename(&partial, &copy)?;
    Ok(copy)
}

/// The copy in place, else this program itself (it could not be copied).
pub fn path(home: &Path) -> Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let copy = home.join("cli").join(exe.file_name().unwrap_or_default());
    Ok(if copy.is_file() { copy } else { exe })
}

/// Whether both files hold the same bytes.
fn same(a: &Path, b: &Path) -> bool {
    let len = |p: &Path| p.metadata().map(|m| m.len()).ok();
    len(a).is_some() && len(a) == len(b) && matches!((std::fs::read(a), std::fs::read(b)), (Ok(x), Ok(y)) if x == y)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_and_replaces_the_binary() {
        let home = std::env::temp_dir().join(format!("quattro-cli-copy-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let v1 = home.join("bin/1/quattro.exe");
        let v2 = home.join("bin/2/quattro.exe");
        for (p, text) in [(&v1, "one"), (&v2, "two!")] {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }

        let copy = install(&home, &v1).unwrap();
        assert_eq!(copy, home.join("cli/quattro.exe"));
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "one");
        // unchanged: nothing is set aside
        install(&home, &v1).unwrap();
        assert_eq!(std::fs::read_dir(home.join("cli")).unwrap().count(), 1);

        // a newer version, then the old version folder gone: the copy is the new one
        install(&home, &v2).unwrap();
        std::fs::remove_dir_all(home.join("bin/1")).unwrap();
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "two!");
        // what was set aside is removed at the next start
        install(&home, &v2).unwrap();
        assert_eq!(std::fs::read_dir(home.join("cli")).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&home);
    }
}
