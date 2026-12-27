//! Reading text from files, arguments or piped stdin, and rejecting shell-rewritten escapes.

use std::io::{IsTerminal, Read};
use std::path::PathBuf;

use anyhow::{Context, Result, bail};

use super::client::agent_session;

/// Message text from arguments; none or `-` reads stdin.
pub(super) fn text_arg(file: Option<PathBuf>, text: Vec<String>) -> Result<String> {
    let s = if let Some(f) = file {
        let mut text = std::fs::read_to_string(&f).with_context(|| format!("reading {}", f.display()))?;
        // Windows PowerShell writes the UTF-8 signature with Set-Content -Encoding utf8.
        if text.starts_with('\u{feff}') {
            text.drain(..'\u{feff}'.len_utf8());
        }
        text
    } else if text.is_empty() || text == ["-"] {
        let mut s = String::new();
        piped_input()?.read_to_string(&mut s)?;
        if s.trim().is_empty() {
            bail!("{NO_INPUT}");
        }
        s
    } else {
        text.join(" ")
    };
    check_text(&s)?;
    Ok(s)
}

const NO_INPUT: &str =
    "nothing was posted: no input arrived. Write the text to a UTF-8 file and run the command with --file PATH";

/// Refuse an empty terminal. Agent shells can also leave an unused pipe open until the CLI exits.
/// Bound only the wait for its first byte; once input starts, the producer can take its time.
pub(super) fn piped_input() -> Result<impl Read> {
    let input = std::io::stdin();
    if input.is_terminal() {
        bail!("{NO_INPUT}");
    }
    first_byte(input, agent_session().is_some() || std::env::var_os("QUATTRO_MEMBER").is_some())
}

fn first_byte(mut input: impl Read + Send + 'static, bounded: bool) -> Result<impl Read> {
    let read = move || -> Result<_> {
        let mut first = [0; 1];
        if input.read(&mut first)? == 0 {
            bail!("{NO_INPUT}");
        }
        Ok(std::io::Cursor::new(first).chain(input))
    };
    if !bounded {
        return read();
    }
    let (send, recv) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let _ = send.send(read());
    });
    recv.recv_timeout(std::time::Duration::from_millis(500)).context(NO_INPUT)?
}

/// Control characters in a message mean the shell rewrote it before it got here (PowerShell turns
/// `` `b `` `` `r `` `` `v `` `` `e `` in double quotes into control codes and drops other backticks;
/// `echo -e` / `printf` do the same with backslashes). Refuse it, so the text is sent again intact.
pub(super) fn check_text(s: &str) -> Result<()> {
    let bad = s.chars().any(|c| c.is_control() && c != '\n' && c != '\t' && c != '\r')
        || s.replace("\r\n", "\n").contains('\r');
    if bad {
        bail!(
            "the text contains control characters: your shell rewrote it (backticks or backslashes were taken as escapes). \
             Nothing was posted. Write the exact text to a UTF-8 file and use --file PATH."
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::check_text;

    #[test]
    fn piped_text_keeps_its_first_byte_and_empty_input_gives_a_file_hint() {
        use std::io::Read;
        let bytes = "λ `code` 'title' \"$price\"\nsecond line".as_bytes();
        let mut text = Vec::new();
        super::first_byte(bytes, true).unwrap().read_to_end(&mut text).unwrap();
        assert_eq!(text, bytes);
        let err = super::first_byte(std::io::empty(), true).err().unwrap();
        assert!(err.to_string().contains("--file PATH"));
    }

    #[test]
    fn a_utf8_file_from_windows_keeps_the_text_without_the_encoding_signature() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("message.txt");
        let message = "`code`\r\n\"ready\" and '$5'";
        std::fs::write(&file, format!("\u{feff}{message}")).unwrap();
        assert_eq!(super::text_arg(Some(file), vec![]).unwrap(), message);
    }

    #[test]
    fn an_agent_pipe_held_open_without_input_returns_a_file_hint() {
        use std::net::{TcpListener, TcpStream};
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let _writer = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (reader, _) = listener.accept().unwrap();
        let error = super::first_byte(reader, true).err().unwrap();
        assert!(error.to_string().contains("nothing was posted"));
    }

    #[test]
    fn text_a_shell_rewrote_is_refused() {
        assert!(check_text("用 `build.py` 和 C:\\Users\\a\\b.log\r\n第二行\t缩进").is_ok());
        // PowerShell "`build`" and "`resize`" in double quotes
        assert!(check_text("skill 里的 \u{8}uild.py").is_err());
        assert!(check_text("跑 \resize_lora.py").is_err());
        assert!(check_text("\u{b}ideo-edit.json").is_err());
    }
}
