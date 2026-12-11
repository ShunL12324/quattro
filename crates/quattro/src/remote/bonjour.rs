//! macOS: the host is announced through the system's Bonjour (mDNSResponder) instead of an mDNS
//! responder of its own. A daemon started by the app is held back by Local Network privacy (its
//! own multicast never reaches the Wi-Fi), and it does not hear other computers' queries either;
//! mDNSResponder answers for it. The registration lives as long as this process holds it: when the
//! daemon exits (a handover included), the system withdraws it.

// FFI to libSystem's dns_sd (DNSServiceRegister); nothing else here is unsafe.
#![allow(unsafe_code)]

use std::ffi::{CString, c_char, c_void};

use anyhow::{Result, bail};

#[repr(C)]
struct Opaque {
    _private: [u8; 0],
}
type ServiceRef = *mut Opaque;

#[link(name = "System", kind = "dylib")]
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
    fn DNSServiceRefDeallocate(sd_ref: ServiceRef);
}

/// A service announced while this is held.
pub struct Registration(ServiceRef);

// The reference is only deallocated, once, by its owner; mDNSResponder does the rest.
unsafe impl Send for Registration {}

impl Drop for Registration {
    fn drop(&mut self) {
        unsafe { DNSServiceRefDeallocate(self.0) }
    }
}

/// Announces `name` as `regtype` (`_quattro._tcp`) on `port`, with TXT `key=value` pairs.
pub fn register(name: &str, regtype: &str, port: u16, txt: &[(&str, &str)]) -> Result<Registration> {
    let record = txt_record(txt)?;
    let (name, regtype) = (CString::new(name)?, CString::new(regtype)?);
    let mut sd: ServiceRef = std::ptr::null_mut();
    // no callback: the result is not needed (a name taken on the network is renamed by the system)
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
            record.len() as u16,
            record.as_ptr().cast(),
            std::ptr::null(),
            std::ptr::null_mut(),
        )
    };
    if err != 0 || sd.is_null() {
        bail!("Bonjour registration failed ({err})");
    }
    Ok(Registration(sd))
}

/// A TXT record: each `key=value` prefixed with its length (at most 255 bytes each).
fn txt_record(pairs: &[(&str, &str)]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    for (k, v) in pairs {
        let item = format!("{k}={v}");
        if item.len() > 255 {
            bail!("TXT entry too long: {k}");
        }
        out.push(item.len() as u8);
        out.extend_from_slice(item.as_bytes());
    }
    if out.len() > u16::MAX as usize {
        bail!("TXT record too long");
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn txt_layout() {
        assert_eq!(txt_record(&[("a", "1"), ("fp", "xy")]).unwrap(), b"\x03a=1\x05fp=xy".to_vec());
        assert!(txt_record(&[("k", &"x".repeat(300))]).is_err());
    }

    /// Registers with the real mDNSResponder (macOS only) and withdraws on drop.
    #[test]
    fn registers_and_withdraws() {
        let r = register("quattro-test", "_quattro-test._tcp", 47999, &[("v", "0")]);
        assert!(r.is_ok(), "{:?}", r.err());
        drop(r);
    }
}
