//! What an IM channel (WeChat, and later others) provides to the hub: logging in, receiving the
//! boss's messages, sending to the boss. Everything protocol-specific stays inside the driver;
//! routing, commands, formatting and the push budget are the hub's (`im::mod`).

use std::time::Duration;

use anyhow::Result;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc;

/// What a channel can carry, so the hub formats and budgets for it.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Caps {
    /// Markdown is shown as text: the hub flattens it.
    pub plain_text: bool,
    /// Longest text one push may hold.
    pub max_text: usize,
    /// Pushes allowed after each message from the boss (`None`: no limit).
    pub pushes_per_inbound: Option<u32>,
    /// How long after the boss's last message pushes are allowed (`None`: always).
    pub reply_window: Option<Duration>,
    /// Largest file the channel takes.
    pub max_file_bytes: u64,
}

/// A logged-in account: driver-specific credentials, and who the boss is on that channel.
#[derive(Clone, Debug)]
pub struct Auth {
    pub data: Value,
    pub owner: String,
}

/// What happens while logging in (shown in the app's settings).
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum LoginStep {
    /// Scan this QR code (an SVG drawing) with the phone.
    Qr { svg: String },
    /// Scanned: confirm on the phone.
    Scanned,
    /// The channel asks for a code shown on the phone.
    NeedCode,
}

/// One message from the boss.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Inbound {
    /// The channel's id for it (repeated deliveries carry the same one).
    pub id: String,
    /// Who sent it (only the account's owner is listened to).
    pub from: String,
    pub text: String,
    /// The text is a voice message's transcript.
    pub voice: bool,
    /// A voice message arrived without a transcript.
    pub voice_without_text: bool,
    pub media: Vec<MediaRef>,
    /// What the channel needs to send a reply (WeChat: the context token).
    pub reply_token: Option<String>,
    /// What it quotes: that message's text (perhaps cut), and the channel's id for it. Either may
    /// be all there is.
    pub quoted: Option<String>,
    pub quoted_id: Option<String>,
    /// The boss is a bot's own message echoing back: only its id is kept, for quotes.
    pub echo: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum MediaKind {
    Image,
    File,
    Video,
}

/// A file the boss sent, fetched on demand with `Channel::fetch`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MediaRef {
    pub kind: MediaKind,
    /// The file's own name when the channel knows it.
    pub name: Option<String>,
    /// Driver-specific: where and how to fetch it.
    pub data: Value,
}

/// One poll's result: messages, and where to continue from.
pub struct Batch {
    pub messages: Vec<Inbound>,
    pub cursor: String,
}

/// Something to send to the boss: one item per push.
pub enum Outbound {
    Text(String),
    Image { bytes: Vec<u8> },
    File { name: String, bytes: Vec<u8> },
}

/// Why a send did not go through.
#[derive(Debug)]
pub enum SendError {
    /// The channel takes no more pushes until the boss writes again.
    WindowClosed,
    /// The login expired: log in again.
    AuthStale,
    Other(anyhow::Error),
}

/// Why a poll did not go through.
#[derive(Debug)]
pub enum PollError {
    AuthStale,
    Other(anyhow::Error),
}

pub trait Channel: Send + Sync {
    /// Stable id, stored with groups and state ("wechat").
    fn id(&self) -> &'static str;
    /// Its name, as people call it.
    fn name(&self) -> &'static str;
    fn caps(&self) -> Caps;
    /// Logs in: reports each step, ends with the account (or an error). `code` delivers a code the
    /// boss typed when the channel asks for one.
    fn login(
        &self,
        steps: mpsc::UnboundedSender<LoginStep>,
        code: mpsc::UnboundedReceiver<String>,
    ) -> BoxFuture<'_, Result<Auth>>;
    /// Waits for the boss's messages (a long poll), from `cursor`.
    fn poll<'a>(&'a self, auth: &'a Auth, cursor: &'a str) -> BoxFuture<'a, Result<Batch, PollError>>;
    /// Sends one item to the boss.
    fn send<'a>(&'a self, auth: &'a Auth, reply_token: &'a str, item: Outbound)
    -> BoxFuture<'a, Result<(), SendError>>;
    /// Fetches a file the boss sent.
    fn fetch<'a>(&'a self, auth: &'a Auth, media: &'a MediaRef) -> BoxFuture<'a, Result<Vec<u8>>>;
}
