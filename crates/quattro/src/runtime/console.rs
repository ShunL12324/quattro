//! Text a child process printed. Engines and most tools print UTF-8, but on Windows a console
//! program (cmd.exe running a `.cmd` wrapper, a tool's error message) prints in the console's code
//! page: GBK (936) on a Chinese system. Read as UTF-8, that comes out as `�ļ�����Ŀ¼…`.
//! Lines that are valid UTF-8 stay as they are; on Windows the others are read in the OEM code
//! page (what a console program started without a console of ours writes in).

use std::borrow::Cow;

/// The output as text.
pub fn text(bytes: &[u8]) -> Cow<'_, str> {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return Cow::Borrowed(s);
    }
    #[cfg(windows)]
    {
        Cow::Owned(by_line(bytes, |line| code_page::decode(line, code_page::oem())))
    }
    #[cfg(not(windows))]
    String::from_utf8_lossy(bytes)
}

/// Each line as UTF-8 when it is, else as `other` reads it.
#[cfg(windows)]
fn by_line(bytes: &[u8], other: impl Fn(&[u8]) -> Option<String>) -> String {
    bytes
        .split_inclusive(|b| *b == b'\n')
        .map(|line| match std::str::from_utf8(line) {
            Ok(s) => s.to_string(),
            Err(_) => other(line).unwrap_or_else(|| String::from_utf8_lossy(line).into_owned()),
        })
        .collect()
}

#[cfg(windows)]
mod code_page {
    use windows_sys::Win32::Globalization::{GetOEMCP, MultiByteToWideChar};

    pub fn oem() -> u32 {
        // SAFETY: no arguments; it only reads the system's setting.
        #[expect(unsafe_code, reason = "Windows exposes its OEM code page through GetOEMCP")]
        unsafe {
            GetOEMCP()
        }
    }

    /// `bytes` in code page `cp`; None when Windows cannot read them so.
    #[expect(unsafe_code, reason = "Windows decodes legacy console output through MultiByteToWideChar")]
    pub fn decode(bytes: &[u8], cp: u32) -> Option<String> {
        let len = i32::try_from(bytes.len()).ok()?;
        if len == 0 {
            return Some(String::new());
        }
        // SAFETY: the input pointer and length describe `bytes`; a null output asks for the size.
        let n = unsafe { MultiByteToWideChar(cp, 0, bytes.as_ptr(), len, std::ptr::null_mut(), 0) };
        let mut wide = vec![0u16; usize::try_from(n).ok().filter(|n| *n > 0)?];
        // SAFETY: `wide` holds exactly the `n` UTF-16 units the first call asked for.
        let n = unsafe { MultiByteToWideChar(cp, 0, bytes.as_ptr(), len, wide.as_mut_ptr(), n) };
        let n = usize::try_from(n).ok().filter(|n| *n > 0)?;
        Some(String::from_utf16_lossy(wide.get(..n)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_stays_as_it_is() {
        assert!(matches!(text("文件 ok\n".as_bytes()), Cow::Borrowed("文件 ok\n")));
    }

    #[cfg(windows)]
    #[test]
    fn gbk_lines_are_read_in_their_code_page() {
        // cmd.exe on a Chinese system: "文件名、目录名或卷标语法不正确。" in GBK
        let gbk: &[u8] = &[
            0xCE, 0xC4, 0xBC, 0xFE, 0xC3, 0xFB, 0xA1, 0xA2, 0xC4, 0xBF, 0xC2, 0xBC, 0xC3, 0xFB, 0xBB, 0xF2, 0xBE, 0xED,
            0xB1, 0xEA, 0xD3, 0xEF, 0xB7, 0xA8, 0xB2, 0xBB, 0xD5, 0xFD, 0xC8, 0xB7, 0xA1, 0xA3, b'\r', b'\n',
        ];
        let mut mixed = "claude: started\n".as_bytes().to_vec();
        mixed.extend_from_slice(gbk);
        let got = by_line(&mixed, |l| code_page::decode(l, 936));
        assert_eq!(got, "claude: started\n文件名、目录名或卷标语法不正确。\r\n");
    }
}
