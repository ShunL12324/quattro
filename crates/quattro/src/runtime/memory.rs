//! How much memory this computer can still give, now.

pub const GB: u64 = 1 << 30;

#[derive(Clone, Copy, Debug)]
pub struct Free {
    /// Of the RAM, by whatever could be let go for it.
    pub ram: u64,
    /// What programs can still ask for (Windows refuses more than that, however much RAM is unused).
    pub promised: u64,
    pub total: u64,
}

impl Free {
    /// Kept free for the boss's own programs: 4 GB, less on a small computer.
    pub fn reserve(&self) -> u64 {
        (4 * GB).min(self.total / 8)
    }
}

#[cfg(windows)]
pub fn free() -> Free {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    #[expect(clippy::cast_possible_truncation, reason = "a small struct")]
    let mut m = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    // SAFETY: the struct says its own size, and is only written to.
    #[expect(unsafe_code, reason = "GlobalMemoryStatusEx writes the system memory counters into our buffer")]
    if unsafe { GlobalMemoryStatusEx(&mut m) } == 0 {
        return unknown();
    }
    Free { ram: m.ullAvailPhys, promised: m.ullAvailPageFile, total: m.ullTotalPhys }
}

#[cfg(not(windows))]
pub fn free() -> Free {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    match (sys.total_memory(), sys.available_memory()) {
        (0, _) | (_, 0) => unknown(),
        (total, ram) => Free { ram, promised: u64::MAX, total },
    }
}

/// Not known: nothing waits for it.
pub fn unknown() -> Free {
    Free { ram: u64::MAX, promised: u64::MAX, total: 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reserve_is_smaller_on_a_small_computer() {
        let reserve = |total| Free { total: total * GB, ..unknown() }.reserve();
        assert_eq!((reserve(32), reserve(8), unknown().reserve()), (4 * GB, GB, 0));
        let now = free();
        assert!(now.total > 0 && now.ram <= now.total, "{now:?}");
    }
}
