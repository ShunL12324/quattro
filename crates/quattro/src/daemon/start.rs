//! How Quattro starts another program: on Windows without the console window that would flash up.

use std::ffi::OsStr;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

/// `program`, run by a blocking caller.
#[expect(clippy::disallowed_methods, reason = "the one helper")]
pub fn blocking(program: impl AsRef<OsStr>) -> std::process::Command {
    #[cfg_attr(not(windows), expect(unused_mut, reason = "only Windows has a window to leave out"))]
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, CREATE_NO_WINDOW);
    cmd
}

/// `program`, awaited by its caller.
pub fn program(program: impl AsRef<OsStr>) -> tokio::process::Command {
    blocking(program).into()
}

/// Puts a program from [`program`] in a process group of its own: what ends this one leaves it alone.
pub fn own_group(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    #[cfg(unix)]
    cmd.process_group(0);
}

/// Starts a program from [`program`] that goes on when this one ends, also when this one runs in a
/// Windows job that ends all in it (where that job lets a program leave).
pub fn outliving(cmd: &mut tokio::process::Command) -> std::io::Result<tokio::process::Child> {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
        match cmd.spawn() {
            // (the job does not let it leave)
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {}
            started => return started,
        }
    }
    own_group(cmd);
    cmd.spawn()
}
