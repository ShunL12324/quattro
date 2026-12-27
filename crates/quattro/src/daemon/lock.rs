//! Locks that outlive a panic.

use std::sync::{Mutex, MutexGuard, PoisonError};

/// Takes a lock, also after somebody panicked while holding it: `unwrap` would then fail for everybody,
/// for as long as the daemon runs.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panic_does_not_close_a_lock_for_good() {
        let m = Mutex::new(1);
        std::thread::scope(|s| {
            let holder = s.spawn(|| {
                let _held = m.lock();
                panic!("while holding it");
            });
            assert!(holder.join().is_err());
        });
        assert!(m.is_poisoned());
        *lock(&m) += 1;
        assert_eq!(*lock(&m), 2);
    }
}
