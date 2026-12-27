//! macOS: the host is announced, and a guest looks for hosts, through the system's Bonjour
//! (mDNSResponder) instead of an mDNS responder of its own. A daemon started by the app is held
//! back by Local Network privacy (its own multicast never reaches the Wi-Fi), and it does not hear
//! other computers' answers or queries either; mDNSResponder does that for it. A registration
//! lives as long as this process holds it: when the daemon exits (a handover included), the system
//! withdraws it.

use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::net::{IpAddr, Ipv4Addr};
use std::time::{Duration, Instant};

use anyhow::{Result, bail};

use super::guest::Found;

#[repr(C)]
struct Opaque {
    _private: [u8; 0],
}
type ServiceRef = *mut Opaque;

type BrowseReply = extern "C" fn(ServiceRef, u32, u32, i32, *const c_char, *const c_char, *const c_char, *mut c_void);
type ResolveReply =
    extern "C" fn(ServiceRef, u32, u32, i32, *const c_char, *const c_char, u16, u16, *const u8, *mut c_void);
type AddrReply = extern "C" fn(ServiceRef, u32, u32, i32, *const c_char, *const libc::sockaddr, u32, *mut c_void);

const FLAG_ADD: u32 = 0x2;
const PROTOCOL_IPV4: u32 = 0x1;

#[link(name = "System", kind = "dylib")]
#[expect(unsafe_code, reason = "declare the system DNS-SD entry points with the native ABI")]
unsafe extern "C" {
    fn DNSServiceRegister(
        sd_ref: *mut ServiceRef,
        flags: u32,
        interface_index: u32,
        name: *const c_char,
        regtype: *const c_char,
        domain: *const c_char,
        host: *const c_char,
        port_network_order: u16,
        txt_len: u16,
        txt_record: *const c_void,
        callback: *const c_void,
        context: *mut c_void,
    ) -> i32;
    fn DNSServiceBrowse(
        sd_ref: *mut ServiceRef,
        flags: u32,
        interface_index: u32,
        regtype: *const c_char,
        domain: *const c_char,
        callback: BrowseReply,
        context: *mut c_void,
    ) -> i32;
    fn DNSServiceResolve(
        sd_ref: *mut ServiceRef,
        flags: u32,
        interface_index: u32,
        name: *const c_char,
        regtype: *const c_char,
        domain: *const c_char,
        callback: ResolveReply,
        context: *mut c_void,
    ) -> i32;
    fn DNSServiceGetAddrInfo(
        sd_ref: *mut ServiceRef,
        flags: u32,
        interface_index: u32,
        protocol: u32,
        hostname: *const c_char,
        callback: AddrReply,
        context: *mut c_void,
    ) -> i32;
    fn DNSServiceRefSockFD(sd_ref: ServiceRef) -> c_int;
    fn DNSServiceProcessResult(sd_ref: ServiceRef) -> i32;
    fn DNSServiceRefDeallocate(sd_ref: ServiceRef);
}

/// An operation with mDNSResponder (a registration, a browse …), ended when dropped.
pub struct Handle(ServiceRef);

// SAFETY: the reference is only used by its owner, then deallocated once; mDNSResponder does the rest.
#[expect(unsafe_code, reason = "the DNS-SD handle transfers exclusive ownership between threads")]
unsafe impl Send for Handle {}

impl Drop for Handle {
    #[expect(unsafe_code, reason = "release the owned DNS-SD reference through libSystem")]
    fn drop(&mut self) {
        // SAFETY: a `Handle` holds a reference mDNSResponder gave out, and this is its only end.
        unsafe { DNSServiceRefDeallocate(self.0) }
    }
}

/// A service announced while this is held.
pub type Registration = Handle;

/// Announces `name` as `regtype` (`_quattro._tcp`) on `port`, with TXT `key=value` pairs.
#[expect(unsafe_code, reason = "DNSServiceRegister borrows native strings and returns an owned handle")]
pub fn register(name: &str, regtype: &str, port: u16, txt: &[(&str, &str)]) -> Result<Registration> {
    let record = txt_record(txt)?;
    let len = u16::try_from(record.len())?;
    let (name, regtype) = (CString::new(name)?, CString::new(regtype)?);
    let mut sd: ServiceRef = std::ptr::null_mut();
    // no callback: the result is not needed (a name taken on the network is renamed by the system)
    // SAFETY: the strings and the record live through the call, which copies them; `len` is the record's.
    let err = unsafe {
        DNSServiceRegister(
            &mut sd,
            0,
            0,
            name.as_ptr(),
            regtype.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            port.to_be(),
            len,
            record.as_ptr().cast(),
            std::ptr::null(),
            std::ptr::null_mut(),
        )
    };
    if err != 0 || sd.is_null() {
        bail!("Bonjour registration failed ({err})");
    }
    Ok(Handle(sd))
}

/// A TXT record: each `key=value` prefixed with its length (at most 255 bytes each).
fn txt_record(pairs: &[(&str, &str)]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    for (k, v) in pairs {
        let item = format!("{k}={v}");
        let Ok(len) = u8::try_from(item.len()) else { bail!("TXT entry too long: {k}") };
        out.push(len);
        out.extend_from_slice(item.as_bytes());
    }
    if out.len() > u16::MAX as usize {
        bail!("TXT record too long");
    }
    Ok(out)
}

/// The value of `key` in a TXT record.
fn txt_value(txt: &[u8], key: &str) -> Option<String> {
    let mut rest = txt;
    while let Some((&len, tail)) = rest.split_first() {
        let (item, next) = tail.split_at((len as usize).min(tail.len()));
        if let Some(v) = item.strip_prefix(key.as_bytes()).and_then(|r| r.strip_prefix(b"=")) {
            return Some(String::from_utf8_lossy(v).into_owned());
        }
        rest = next;
    }
    None
}

// ---------------------------------------------------------------- looking for hosts

/// A service seen while browsing: name, type, domain, interface.
type Seen = (CString, CString, CString, u32);
/// A service resolved: its host name, port and TXT record.
type Resolved = (CString, u16, Vec<u8>);

/// Hosts announcing `regtype` within about `within`: browse, then resolve each (port, TXT), then
/// its IPv4 addresses. Blocking: run it off the async runtime.
#[expect(unsafe_code, reason = "the DNS-SD operations pass raw context pointers to their callbacks")]
pub fn browse(regtype: &str, within: Duration) -> Vec<Found> {
    let start = Instant::now();
    let Ok(regtype) = CString::new(regtype) else { return vec![] };
    // 1. who is there (most of the time goes here)
    let mut seen: Vec<Seen> = vec![];
    let mut sd: ServiceRef = std::ptr::null_mut();
    let ctx = (&mut seen as *mut Vec<Seen>).cast();
    // SAFETY: `regtype` lives through the call; `ctx` is `seen`, which outlives `browsing`, and is only
    // written by `on_browse` within `pump`.
    if unsafe { DNSServiceBrowse(&mut sd, 0, 0, regtype.as_ptr(), std::ptr::null(), on_browse, ctx) } != 0 {
        return vec![];
    }
    let browsing = Handle(sd);
    pump(&[&browsing], start + within * 2 / 3);
    drop(browsing);
    // 2. where each one listens and what it says
    let mut resolved: Vec<Resolved> = vec![];
    let mut resolving = vec![];
    for (name, ty, domain, ifindex) in &seen {
        let mut sd: ServiceRef = std::ptr::null_mut();
        let ctx = (&mut resolved as *mut Vec<Resolved>).cast();
        // SAFETY: the strings live through the call; `ctx` is `resolved`, which outlives `resolving`, and
        // is only written by `on_resolve` within `pump`.
        let err = unsafe {
            DNSServiceResolve(&mut sd, 0, *ifindex, name.as_ptr(), ty.as_ptr(), domain.as_ptr(), on_resolve, ctx)
        };
        if err == 0 {
            resolving.push(Handle(sd));
        }
    }
    pump(&resolving.iter().collect::<Vec<_>>(), start + within * 5 / 6);
    drop(resolving);
    // 3. its addresses
    let mut found: Vec<Found> = vec![];
    for (host, port, txt) in resolved {
        let fingerprint = txt_value(&txt, "fp").unwrap_or_default();
        if fingerprint.is_empty() || found.iter().any(|f| f.fingerprint == fingerprint) {
            continue;
        }
        let mut ips: Vec<IpAddr> = vec![];
        let mut sd: ServiceRef = std::ptr::null_mut();
        let ctx = (&mut ips as *mut Vec<IpAddr>).cast();
        // SAFETY: `host` lives through the call; `ctx` is `ips`, which outlives `asking`, and is only
        // written by `on_addr` within `pump`.
        if unsafe { DNSServiceGetAddrInfo(&mut sd, 0, 0, PROTOCOL_IPV4, host.as_ptr(), on_addr, ctx) } != 0 {
            continue;
        }
        let asking = Handle(sd);
        pump(&[&asking], (start + within).max(Instant::now() + Duration::from_millis(200)));
        drop(asking);
        let name = txt_value(&txt, "name").unwrap_or_default();
        found.push(Found { fingerprint, name, port, ips });
    }
    found
}

/// Hands the replies waiting on these operations to their callbacks until `until`.
#[expect(unsafe_code, reason = "poll native service descriptors before processing DNS-SD callbacks")]
fn pump(ops: &[&Handle], until: Instant) {
    if ops.is_empty() {
        return;
    }
    let Ok(count) = libc::nfds_t::try_from(ops.len()) else { return };
    let mut fds: Vec<libc::pollfd> = ops
        .iter()
        // SAFETY: the reference is valid while its `Handle` is held.
        .map(|h| libc::pollfd { fd: unsafe { DNSServiceRefSockFD(h.0) }, events: libc::POLLIN, revents: 0 })
        .collect();
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        let ms = c_int::try_from(left.as_millis()).unwrap_or(c_int::MAX).max(1);
        // SAFETY: `fds` holds `count` entries.
        if unsafe { libc::poll(fds.as_mut_ptr(), count, ms) } <= 0 {
            return;
        }
        for (fd, h) in fds.iter_mut().zip(ops) {
            if fd.revents & libc::POLLIN != 0 {
                // SAFETY: the reference is valid while its `Handle` is held.
                unsafe { DNSServiceProcessResult(h.0) };
            }
            fd.revents = 0;
        }
    }
}

#[expect(unsafe_code, reason = "the browse callback receives native service names and a context pointer")]
extern "C" fn on_browse(
    _sd: ServiceRef,
    flags: u32,
    ifindex: u32,
    err: i32,
    name: *const c_char,
    regtype: *const c_char,
    domain: *const c_char,
    ctx: *mut c_void,
) {
    if err != 0 || flags & FLAG_ADD == 0 || name.is_null() || regtype.is_null() || domain.is_null() {
        return;
    }
    // SAFETY: `ctx` is the list `browse` passed in; it waits in `pump` meanwhile and does not touch it.
    let seen = unsafe { &mut *ctx.cast::<Vec<Seen>>() };
    // SAFETY: not null (above); mDNSResponder's strings are valid during this call.
    let (name, regtype, domain) = unsafe { (CStr::from_ptr(name), CStr::from_ptr(regtype), CStr::from_ptr(domain)) };
    if !seen.iter().any(|s| s.0.as_c_str() == name) {
        seen.push((name.into(), regtype.into(), domain.into(), ifindex));
    }
}

#[expect(unsafe_code, reason = "the resolver callback receives native TXT bytes and a context pointer")]
extern "C" fn on_resolve(
    _sd: ServiceRef,
    _flags: u32,
    _ifindex: u32,
    err: i32,
    _fullname: *const c_char,
    host: *const c_char,
    port: u16,
    txt_len: u16,
    txt: *const u8,
    ctx: *mut c_void,
) {
    if err != 0 || host.is_null() {
        return;
    }
    // SAFETY: `ctx` is the list `browse` passed in; it waits in `pump` meanwhile and does not touch it.
    let out = unsafe { &mut *ctx.cast::<Vec<Resolved>>() };
    // SAFETY: not null (above); mDNSResponder's string is valid during this call.
    let host: CString = unsafe { CStr::from_ptr(host) }.into();
    let port = u16::from_be(port);
    let txt = if txt.is_null() {
        vec![]
    } else {
        // SAFETY: mDNSResponder passes the record's length with it; both are valid during this call.
        unsafe { std::slice::from_raw_parts(txt, txt_len as usize) }.to_vec()
    };
    if !out.iter().any(|r| r.0 == host && r.1 == port) {
        out.push((host, port, txt));
    }
}

#[expect(unsafe_code, reason = "the address callback receives a native socket address and a context pointer")]
extern "C" fn on_addr(
    _sd: ServiceRef,
    _flags: u32,
    _ifindex: u32,
    err: i32,
    _host: *const c_char,
    addr: *const libc::sockaddr,
    _ttl: u32,
    ctx: *mut c_void,
) {
    // SAFETY: not null; valid during this call.
    if err != 0 || addr.is_null() || i32::from(unsafe { (*addr).sa_family }) != libc::AF_INET {
        return;
    }
    // SAFETY: `ctx` is the list `browse` passed in; it waits in `pump` meanwhile and does not touch it.
    let ips = unsafe { &mut *ctx.cast::<Vec<IpAddr>>() };
    // SAFETY: an address of the family AF_INET (above) is a `sockaddr_in`.
    let v4 = unsafe { &*addr.cast::<libc::sockaddr_in>() };
    ips.push(Ipv4Addr::from(u32::from_be(v4.sin_addr.s_addr)).into());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn txt_layout() {
        let rec = txt_record(&[("a", "1"), ("fp", "xy")]).unwrap();
        assert_eq!(rec, b"\x03a=1\x05fp=xy".to_vec());
        assert_eq!(txt_value(&rec, "fp").as_deref(), Some("xy"));
        assert_eq!(txt_value(&rec, "f"), None);
        assert!(txt_record(&[("k", &"x".repeat(300))]).is_err());
    }

    /// Registers with the real mDNSResponder and finds itself by browsing (macOS only).
    #[test]
    fn finds_what_is_registered() {
        let fp = format!("{:064x}", std::process::id());
        let r = register("quattro-browse-test", "_quattro-bt._tcp", 47998, &[("name", "bt"), ("fp", &fp)]);
        assert!(r.is_ok(), "{:?}", r.err());
        std::thread::sleep(Duration::from_millis(300));
        let found = browse("_quattro-bt._tcp", Duration::from_millis(2500));
        let me = found.iter().find(|f| f.fingerprint == fp).expect("found itself");
        assert_eq!((me.name.as_str(), me.port), ("bt", 47998));
        assert!(!me.ips.is_empty());
        drop(r);
        std::thread::sleep(Duration::from_millis(300));
        assert!(browse("_quattro-bt._tcp", Duration::from_millis(1500)).iter().all(|f| f.fingerprint != fp));
    }
}
