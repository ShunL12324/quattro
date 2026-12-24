//! Evidence kept in Quattro's database while the project folder is present.
use std::path::Path;

use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub struct Identity {
    file: Option<(u64, u64)>,
    /// An existing commit and the project's path inside that repository survive a move across disks.
    repository: Option<(String, String)>,
}

impl Identity {
    pub fn read(dir: &Path) -> Self {
        Self { file: file_id(dir), repository: crate::git::checkpoint(dir) }
    }

    /// Without a guess: the very folder, wherever it is now.
    pub fn is(&self, dir: &Path) -> bool {
        self.file.is_some()
            && self.file == file_id(dir)
            && self.repository.as_ref().is_none_or(|(at, inside)| crate::git::contains_checkpoint(dir, at, inside))
    }

    pub fn matches(&self, dir: &Path) -> bool {
        let candidate = file_id(dir);
        if self.file.is_some() && self.file == candidate {
            return true;
        }
        // (cloned again or restored from a copy, it is another folder with the same history)
        if let Some((commit, prefix)) = &self.repository {
            return crate::git::contains_checkpoint(dir, commit, prefix);
        }
        // A plain folder copied across volumes has no portable identifier.
        !matches!((self.file, candidate), (Some((old, _)), Some((new, _))) if old == new)
    }
}

#[cfg(unix)]
fn file_id(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let info = path.metadata().ok()?;
    Some((info.dev(), info.ino()))
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn file_id(path: &Path) -> Option<(u64, u64)> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, GetFileInformationByHandle,
    };
    let file = std::fs::File::options().access_mode(0).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path).ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns a live handle and info is writable for the duration of the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return None;
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    (index != 0).then_some((u64::from(info.dwVolumeSerialNumber), index))
}
