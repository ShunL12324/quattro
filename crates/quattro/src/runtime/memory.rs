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

    /// Whether `more` can be taken with the reserve left.
    pub fn holds(&self, more: u64) -> bool {
        self.ram.min(self.promised) >= self.reserve() + more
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
    fn a_reserve_stays_free_in_both() {
        let f = |ram, promised, total| Free { ram: ram * GB, promised: promised * GB, total: total * GB };
        assert!(f(6, 6, 32).holds(2 * GB));
        assert!(!f(5, 60, 32).holds(2 * GB) && !f(60, 5, 32).holds(2 * GB));
        assert!(f(3, 9, 8).holds(2 * GB), "1 GB is enough on a small computer");
        assert!(unknown().holds(100 * GB));
        let now = free();
        assert!(now.total > 0 && now.ram <= now.total, "{now:?}");
    }
}
