//! Windows: a guest looks for hosts through the system's DNS Client (DnsServiceBrowse and
//! DnsServiceResolve, Windows 10 and later) instead of an mDNS responder of its own. An mDNS
//! responder in this process binds UDP 0.0.0.0:5353, and Windows Firewall asks the boss to allow
//! public and private networks for every quattro.exe path that does so (each version, each test
//! build); the DNS Client sends and receives the queries for us, and this process opens no socket.

use std::ffi::c_void;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use windows_sys::Win32::NetworkManagement::Dns::{
    DNS_QUERY_REQUEST_VERSION1, DNS_RECORDW, DNS_SERVICE_BROWSE_REQUEST, DNS_SERVICE_BROWSE_REQUEST_0,
    DNS_SERVICE_CANCEL, DNS_SERVICE_INSTANCE, DNS_SERVICE_RESOLVE_REQUEST, DNS_TYPE_PTR, DnsFree, DnsFreeRecordList,
    DnsServiceBrowse, DnsServiceBrowseCancel, DnsServiceFreeInstance, DnsServiceResolve, DnsServiceResolveCancel,
};

use super::guest::Found;

/// DnsServiceBrowse / DnsServiceResolve accepted the request; results come to the callback.
const DNS_REQUEST_PENDING: i32 = 9506;
/// The status a callback gets once its request was cancelled (ERROR_CANCELLED).
const CANCELLED: u32 = 1223;
/// How long to wait for the callback that confirms a cancel before giving up on it (its context is
/// then left allocated rather than freed under a callback that may still come).
const CANCEL_WAIT: Duration = Duration::from_secs(2);

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

/// A NUL-terminated UTF-16 string from the API.
///
/// # Safety
/// `p` is null or points to a NUL-terminated UTF-16 string.
#[expect(unsafe_code, reason = "DNS records expose null-terminated wide strings")]
unsafe fn text(p: *const u16) -> String {
    if p.is_null() {
        return String::new();
    }
    let mut n = 0;
    // SAFETY: the string is NUL-terminated (the caller's contract)
    while unsafe { *p.add(n) } != 0 {
        n += 1;
    }
    // SAFETY: `n` UTF-16 units are readable at `p`
    String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, n) })
}

/// What a callback fills in, and whether its request has ended (cancelled or answered).
struct Slot<T> {
    state: Mutex<(T, bool)>,
    ended: Condvar,
}

impl<T> Slot<T> {
    fn new(v: T) -> Arc<Self> {
        Arc::new(Self { state: Mutex::new((v, false)), ended: Condvar::new() })
    }

    /// Waits until the request ended or the deadline passed; true when it ended.
    fn wait(&self, until: Instant) -> bool {
        let mut s = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        while !s.1 {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            s = self.ended.wait_timeout(s, left).unwrap_or_else(PoisonError::into_inner).0;
        }
        true
    }
}

/// Instance names of the service (`NAME._quattro._tcp.local`) announced within `within`.
#[expect(unsafe_code, reason = "the Windows browse callback borrows DNS records and receives a raw context pointer")]
fn browse_names(service: &str, within: Duration) -> Vec<String> {
    unsafe extern "system" fn found(status: u32, ctx: *const c_void, records: *const DNS_RECORDW) {
        // SAFETY: `ctx` is the Arc<Slot> handed to DnsServiceBrowse, alive until the cancel ends
        let slot = unsafe { &*(ctx as *const Slot<Vec<String>>) };
        let mut s = slot.state.lock().unwrap_or_else(PoisonError::into_inner);
        let mut r = records;
        while !r.is_null() {
            // SAFETY: a record list from the API, walked through its pNext links
            let rec = unsafe { &*r };
            if rec.wType == DNS_TYPE_PTR {
                // SAFETY: a PTR record's data is its target name
                let name = unsafe { text(rec.Data.PTR.pNameHost) };
                if !name.is_empty() && !s.0.contains(&name) {
                    s.0.push(name);
                }
            }
            r = rec.pNext;
        }
        if !records.is_null() {
            // SAFETY: the list was given to this callback to free
            unsafe { DnsFree(records as *const c_void, DnsFreeRecordList) };
        }
        if status == CANCELLED {
            s.1 = true;
            slot.ended.notify_all();
        }
    }
    let slot = Slot::new(Vec::new());
    let ctx = Arc::into_raw(slot.clone());
    let query = wide(service);
    let request = DNS_SERVICE_BROWSE_REQUEST {
        Version: DNS_QUERY_REQUEST_VERSION1,
        InterfaceIndex: 0,
        QueryName: query.as_ptr(),
        Anonymous: DNS_SERVICE_BROWSE_REQUEST_0 { pBrowseCallback: Some(found) },
        pQueryContext: ctx as *mut c_void,
    };
    let mut cancel = DNS_SERVICE_CANCEL { reserved: std::ptr::null_mut() };
    // SAFETY: the request and its strings live across the call; the context until the cancel ends
    if unsafe { DnsServiceBrowse(&request, &mut cancel) } != DNS_REQUEST_PENDING {
        // SAFETY: the request was not taken, so the callback never runs: the context is ours again
        drop(unsafe { Arc::from_raw(ctx) });
        return vec![];
    }
    std::thread::sleep(within);
    // SAFETY: `cancel` is the handle DnsServiceBrowse filled in
    unsafe { DnsServiceBrowseCancel(&cancel) };
    if slot.wait(Instant::now() + CANCEL_WAIT) {
        // SAFETY: the cancel ended, no callback comes any more
        drop(unsafe { Arc::from_raw(ctx) });
    }
    std::mem::take(&mut slot.state.lock().unwrap_or_else(PoisonError::into_inner).0)
}

/// One instance resolved: its port, addresses and TXT properties.
#[expect(
    unsafe_code,
    reason = "the Windows resolver returns a native instance and uses the callback context until completion"
)]
fn resolve(instance: &str, until: Instant) -> Option<Found> {
    unsafe extern "system" fn resolved(status: u32, ctx: *const c_void, inst: *const DNS_SERVICE_INSTANCE) {
        // SAFETY: `ctx` is the Arc<Slot> handed to DnsServiceResolve, alive until the request ends
        let slot = unsafe { &*(ctx as *const Slot<Option<Found>>) };
        let mut s = slot.state.lock().unwrap_or_else(PoisonError::into_inner);
        if status == 0 && !inst.is_null() {
            // SAFETY: an instance from the API, freed below
            let i = unsafe { &*inst };
            let mut props = Vec::new();
            for k in 0..i.dwPropertyCount as usize {
                // SAFETY: `keys` and `values` hold dwPropertyCount strings each
                let (key, value) = unsafe { (text(*i.keys.add(k)), text(*i.values.add(k))) };
                props.push((key, value));
            }
            let prop = |name: &str| props.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()).unwrap_or_default();
            let mut ips = Vec::new();
            if !i.ip4Address.is_null() {
                // SAFETY: an IPv4 address, in network order as stored
                ips.push(IpAddr::V4(Ipv4Addr::from(unsafe { *i.ip4Address }.to_ne_bytes())));
            }
            if !i.ip6Address.is_null() {
                // SAFETY: an IPv6 address, 16 bytes
                ips.push(IpAddr::V6(Ipv6Addr::from(unsafe { (*i.ip6Address).IP6Byte })));
            }
            s.0 = Some(Found { fingerprint: prop("fp"), name: prop("name"), port: i.wPort, ips });
        }
        if !inst.is_null() {
            // SAFETY: the instance was given to this callback to free
            unsafe { DnsServiceFreeInstance(inst) };
        }
        s.1 = true;
        slot.ended.notify_all();
    }
    let slot = Slot::new(None);
    let ctx = Arc::into_raw(slot.clone());
    let mut query = wide(instance);
    let request = DNS_SERVICE_RESOLVE_REQUEST {
        Version: DNS_QUERY_REQUEST_VERSION1,
        InterfaceIndex: 0,
        QueryName: query.as_mut_ptr(),
        pResolveCompletionCallback: Some(resolved),
        pQueryContext: ctx as *mut c_void,
    };
    let mut cancel = DNS_SERVICE_CANCEL { reserved: std::ptr::null_mut() };
    // SAFETY: as for the browse
    if unsafe { DnsServiceResolve(&request, &mut cancel) } != DNS_REQUEST_PENDING {
        // SAFETY: the request was not taken, so the callback never runs
        drop(unsafe { Arc::from_raw(ctx) });
        return None;
    }
    let mut ended = slot.wait(until);
    if !ended {
        // SAFETY: `cancel` is the handle DnsServiceResolve filled in
        unsafe { DnsServiceResolveCancel(&cancel) };
        ended = slot.wait(Instant::now() + CANCEL_WAIT);
    }
    if ended {
        // SAFETY: the request ended, no callback comes any more
        drop(unsafe { Arc::from_raw(ctx) });
    }
    slot.state.lock().unwrap_or_else(PoisonError::into_inner).0.take()
}

/// The hosts announcing `service` (`_quattro._tcp.local.`) on this network, as found within about
/// `within` (browsing, then resolving each one found).
pub(super) fn browse(service: &str, within: Duration) -> Vec<Found> {
    let service = service.trim_end_matches('.');
    let names = browse_names(service, within);
    let until = Instant::now() + within;
    names.iter().filter_map(|n| resolve(n, until)).filter(|f| !f.fingerprint.is_empty()).collect()
}
