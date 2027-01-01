//! Whether a turn failed of something that passes by itself: a server error, an overloaded model, a
//! connection that broke or could not be made. Only such a turn is tried again (crate::scheduler).
//! In doubt it is not: a member that is not signed in or asks for an unknown model fails the same each time.

use serde_json::Value;

use super::{Engine, Outcome};

/// `engine`: as on the member.
pub fn passes(engine: &str, out: &Outcome) -> bool {
    if out.ok || out.stopped {
        return false;
    }
    if let Some(known) = out.passing {
        return known;
    }
    let error = out.error.as_deref().unwrap_or_default().trim().to_lowercase();
    match Engine::parse(engine) {
        Some(Engine::Claude) => claude(&error),
        Some(Engine::Codex) => codex_text(&error),
        Some(Engine::Agy) => agy(&error),
        None => false,
    }
}

/// What no later try gets past, also where the connection is spoken of.
const STAYS: [&str; 8] =
    ["certificate", "sign in", "log in", "/login", "authenticat", "unauthorized", "usage limit", "api key"];

fn stays(error: &str) -> bool {
    STAYS.iter().any(|s| error.contains(s))
}

fn server_status(status: u64) -> bool {
    status == 408 || (500..600).contains(&status)
}

/// Claude Code says `API Error: 502 …`, `API Error: Connection dropped (ECONNRESET)…`, and without a
/// connection at all `Unable to connect to API …`.
fn claude(error: &str) -> bool {
    let (said, text) = match error.strip_prefix("api error:") {
        Some(rest) => (true, rest.trim_start()),
        None => (false, error),
    };
    if stays(text) {
        return false;
    }
    const UNMARKED: [&str; 2] = ["unable to connect to api", "connection error"];
    const MARKED: [&str; 12] = [
        "connection dropped",
        "connection refused",
        "connection lost",
        "connection closed",
        "connection reset",
        "connection timed out",
        "the response stopped arriving",
        "the operation timed out",
        "request timed out",
        "dns resolution",
        "repeated 529",
        "overloaded",
    ];
    if UNMARKED.iter().any(|s| text.starts_with(s)) {
        return true;
    }
    if !said {
        return false;
    }
    let digits: String = text.chars().take_while(char::is_ascii_digit).collect();
    if digits.len() == 3 {
        return digits.parse().is_ok_and(server_status);
    }
    MARKED.iter().any(|s| text.starts_with(s))
}

/// Codex's own word for why a turn failed (`codexErrorInfo`, beside the message). `None`: it says nothing
/// that decides it.
pub fn codex(info: &Value) -> Option<bool> {
    if let Some(name) = info.as_str() {
        return match name {
            "serverOverloaded" | "internalServerError" => Some(true),
            "other" => None,
            _ => Some(false),
        };
    }
    let (name, about) = info.as_object()?.iter().next()?;
    match name.as_str() {
        "httpConnectionFailed"
        | "responseStreamConnectionFailed"
        | "responseStreamDisconnected"
        | "responseTooManyFailedAttempts" => Some(about["httpStatusCode"].as_u64().is_none_or(server_status)),
        _ => Some(false),
    }
}

fn codex_text(error: &str) -> bool {
    if stays(error) {
        return false;
    }
    let status = ["unexpected status ", "exceeded retry limit, last status: "]
        .iter()
        .find_map(|s| error.strip_prefix(s))
        .and_then(|rest| rest.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok());
    match status {
        Some(status) => server_status(status),
        None => {
            error.starts_with("stream disconnected before completion") || error.starts_with("error sending request")
        }
    }
}

/// Antigravity has no code for it. These are the words of Go's network library and of Google's API
/// (none was ever recorded here; `agy acp stopped during the turn` does not say why, so it is not among them).
fn agy(error: &str) -> bool {
    const LOST: [&str; 9] = [
        "no such host",
        "connection reset by peer",
        "connection refused",
        "i/o timeout",
        "tls handshake timeout",
        "network is unreachable",
        "forcibly closed by the remote host",
        "unavailable (code 503)",
        "internal (code 500)",
    ];
    !stays(error) && LOST.iter().any(|s| error.contains(s))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fails(engine: &str, error: &str) -> bool {
        passes(engine, &Outcome { error: Some(error.into()), ..Default::default() })
    }

    #[test]
    fn what_passes_by_itself() {
        for e in [
            "API Error: 502 {\"error\":\"upstream request failed\"}. This is a server-side issue, usually temporary — try again in a moment.",
            "API Error: 500 {\"error\":\"token refresh failed\"}. This is a server-side issue, usually temporary",
            "API Error: 529 {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\"}}",
            "API Error: Repeated 529 Overloaded errors",
            "API Error: Connection dropped (ECONNRESET). Check the proxy or network",
            "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)",
            "API Error: The response stopped arriving. The response above may be incomplete.",
            "API Error: Connection lost mid-response. The response above may be incomplete.",
            "API Error: Connection closed before the response finished",
            "API Error: The operation timed out",
            "API Error: DNS resolution timed out",
            "API Error: Unable to connect to API (EPROTO)",
            "Unable to connect to API. Check your internet connection",
            "Connection error.",
        ] {
            assert!(fails("claude", e), "{e}");
        }
        assert!(fails("codex", "stream disconnected before completion: error sending request for url (http://x/)"));
        assert!(fails("codex", "unexpected status 502 Bad Gateway: upstream, url: http://x/"));
        assert!(fails("agy", "dial tcp: lookup example.com: no such host"));
        assert!(fails("agy", "UNAVAILABLE (code 503): The model is overloaded."));
    }

    #[test]
    fn what_stays_as_it_is() {
        for e in [
            "API Error: 400 {\"error\":\"bad request\"}",
            "API Error: 401 {\"error\":\"invalid\"}",
            "API Error: 403 forbidden",
            "API Error: 429 rate limited",
            "API Error: Unable to connect to API: SSL certificate verification failed",
            "API Error: Connection refused: sign in to network or proxy",
            "You've hit your usage limit · resets 3pm",
            "Claude usage limit reached",
            "Not logged in · Please run /login",
            "Request too large (max 32MB). Double press esc to go back",
            "starting claude (C:/x/claude.exe): 目录名称无效。 (os error 267)",
            "the Claude Code session ended during the turn",
            "the turn ran longer than 180 minutes",
            "nul byte found in provided data",
            "claude failed without saying why",
            "I fixed the handling of API Error: 502 and Connection dropped",
            "",
        ] {
            assert!(!fails("claude", e), "{e}");
        }
        assert!(!fails("codex", "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account."));
        assert!(!fails("codex", "unexpected status 401 Unauthorized: url: http://x/"));
        assert!(!fails("codex", "unexpected status 429 Too Many Requests"));
        assert!(!fails("codex", "The posting command failed and no message reached the chat."));
        for e in [
            "agy acp stopped during the turn",
            "agy session/new: Authentication required",
            "Unknown model ID",
            "no activity for 60 minutes",
        ] {
            assert!(!fails("agy", e), "{e}");
        }
        assert!(!passes(
            "claude",
            &Outcome { stopped: true, error: Some("API Error: 502".into()), ..Default::default() }
        ));
    }

    #[test]
    fn codex_says_what_it_was() {
        for (info, passes) in [
            (json!("serverOverloaded"), Some(true)),
            (json!("internalServerError"), Some(true)),
            (json!({ "httpConnectionFailed": { "httpStatusCode": null } }), Some(true)),
            (json!({ "responseStreamDisconnected": { "httpStatusCode": 502 } }), Some(true)),
            (json!({ "responseTooManyFailedAttempts": { "httpStatusCode": 401 } }), Some(false)),
            (json!({ "responseTooManyFailedAttempts": { "httpStatusCode": 429 } }), Some(false)),
            (json!("usageLimitExceeded"), Some(false)),
            (json!("unauthorized"), Some(false)),
            (json!({ "activeTurnNotSteerable": { "turnKind": "review" } }), Some(false)),
            (json!("other"), None),
            (Value::Null, None),
        ] {
            assert_eq!(codex(&info), passes, "{info}");
        }
        // (its word comes before the text)
        let out = Outcome {
            error: Some("stream disconnected before completion".into()),
            passing: Some(false),
            ..Default::default()
        };
        assert!(!passes("codex", &out));
    }
}
