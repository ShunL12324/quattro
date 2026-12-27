//! Codex members run as threads on one Codex app-server (`codex app-server`, JSON-RPC over a
//! local WebSocket) that the daemon starts once and keeps: one thread per member while its setup
//! is unchanged. A turn is `turn/start` on the member's thread, followed through the server's
//! notifications until `turn/completed`; messages that arrive meanwhile are added to the running
//! turn with `turn/steer`.
//!
//! The server runs on its own, not as the daemon's child: a turn goes on while no client is
//! connected, so a daemon handing over leaves it running, and the next daemon connects to the same
//! server (`<home>/codex-server.json`), rejoins the thread with `thread/resume` and follows the
//! turn on — or reads how it ended with `thread/turns/list` (observed with codex-cli 0.170). The
//! server listens on 127.0.0.1 only and takes a connection only with its token (a file in
//! `<home>`, `--ws-auth capability-token`).
//!
//! The protocol (codex-cli 0.170): requests `{id, method, params}`, answers `{id, result | error}`,
//! notifications `{method, params}` (no `jsonrpc` field), one per WebSocket text frame. Thread and
//! turn notifications name their `threadId`, which is how they reach the turn that waits for them.

mod server;
mod settings;
mod threads;
mod turn;

pub(crate) use server::end_left;
pub(super) use server::{park, preview};
pub(super) use threads::{forget, fork};
pub(super) use turn::{run_turn, token_usage};
