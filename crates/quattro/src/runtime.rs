//! Operating system services for processes, memory, paths and build jobs.

#[cfg_attr(not(test), expect(dead_code, reason = "crate::wakeups does not call it yet"))]
pub(crate) mod checks;
pub(crate) mod console;
pub(crate) mod heavy;
pub(crate) mod leftovers;
pub(crate) mod places;
pub(crate) mod user_path;
