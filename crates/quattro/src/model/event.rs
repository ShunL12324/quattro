//! What the app is told as it happens, here and on paired computers.

use serde::Serialize;

use super::{Card, Group, Member, Message, Run, Shares, ThreadWork};

/// Live update pushed to the GUI over server-sent events.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    Group {
        group: Group,
    },
    GroupRemoved {
        group_id: i64,
    },
    /// A thread stands differently (store/work.rs).
    Work {
        group_id: i64,
        work: ThreadWork,
    },
    WakeupsChanged {
        group_id: i64,
    },
    /// Which chats of a project change the same files, whole (App::shares).
    Shares {
        group_id: i64,
        shares: Vec<Shares>,
    },
    Message {
        group_id: i64,
        message: Message,
    },
    /// What a member said while it worked (kind `aside`): apart from messages, so that an app that
    /// does not know them leaves them out.
    Aside {
        group_id: i64,
        message: Message,
    },
    Member {
        group_id: i64,
        member: Member,
    },
    /// A member has another name; everything it said and did here is under the new one.
    MemberRenamed {
        group_id: i64,
        from: String,
        to: String,
    },
    MemberRemoved {
        group_id: i64,
        name: String,
    },
    Card {
        group_id: i64,
        card: Card,
    },
    /// A card's owner gave it to the lead: its work is handed in.
    HandedBack {
        group_id: i64,
        card: i64,
        member: String,
    },
    Run {
        group_id: i64,
        run: Run,
    },
    /// A document of the group's library was added, changed, removed or restored (crate::library).
    Library {
        group_id: i64,
    },
    /// The daemon is handing over to a newer version; `waits_for`: the members whose turns it waits
    /// for (crate::daemon::handover).
    Draining {
        waits_for: Vec<String>,
    },
    /// What the boss paused, or who waits for its end, changed (crate::daemon::pause).
    Pause {
        pause: crate::daemon::pause::Paused,
    },
    /// The IM channels changed (login, window, pushes, groups on them): crate::im::Status, each.
    Im {
        channels: serde_json::Value,
    },
    /// This computer's remote control (crate::remote::host::status).
    RemoteHost {
        host: serde_json::Value,
    },
    /// The computers this one is paired with, and how each is (crate::remote::guest::list).
    RemoteHosts {
        hosts: serde_json::Value,
    },
    /// A message from a group here for a group on a paired guest computer (crate::relay); only
    /// that computer's event stream carries it.
    Relay {
        device: i64,
        id: i64,
        item: serde_json::Value,
    },
    /// An engine's usage allowance changed (crate::engine::quota).
    Quota {
        snapshot: crate::engine::quota::Quota,
    },
    /// The settings file changed, or has a mistake now (crate::engine::usage::show).
    UsageSettings {
        settings: serde_json::Value,
    },
    /// An event of a paired computer, as it sent it.
    #[serde(rename = "remote_event")]
    Relayed {
        host: i64,
        event: serde_json::Value,
    },
}

impl Event {
    /// The group (a project or a thread) it is about.
    pub fn group_id(&self) -> Option<i64> {
        match self {
            Self::Group { group } => Some(group.id),
            Self::GroupRemoved { group_id }
            | Self::Work { group_id, .. }
            | Self::WakeupsChanged { group_id }
            | Self::Shares { group_id, .. }
            | Self::Message { group_id, .. }
            | Self::Aside { group_id, .. }
            | Self::Member { group_id, .. }
            | Self::MemberRemoved { group_id, .. }
            | Self::Card { group_id, .. }
            | Self::HandedBack { group_id, .. }
            | Self::Run { group_id, .. }
            | Self::Library { group_id } => Some(*group_id),
            // (a rename goes also to an app that asked for no threads)
            Self::MemberRenamed { .. }
            | Self::Draining { .. }
            | Self::Pause { .. }
            | Self::Im { .. }
            | Self::RemoteHost { .. }
            | Self::RemoteHosts { .. }
            | Self::Relay { .. }
            | Self::Quota { .. }
            | Self::UsageSettings { .. }
            | Self::Relayed { .. } => None,
        }
    }

    /// Whether a paired computer is sent it: it sees the groups here, not this computer's own settings,
    /// channels and pairings. Every event says so itself, a new one too.
    pub fn for_paired(&self) -> bool {
        match self {
            Self::Group { .. }
            | Self::GroupRemoved { .. }
            | Self::Work { .. }
            | Self::WakeupsChanged { .. }
            | Self::Shares { .. }
            | Self::Message { .. }
            | Self::Aside { .. }
            | Self::Member { .. }
            | Self::MemberRenamed { .. }
            | Self::MemberRemoved { .. }
            | Self::Card { .. }
            | Self::HandedBack { .. }
            | Self::Run { .. }
            | Self::Library { .. }
            | Self::Draining { .. }
            | Self::Pause { .. }
            // (only the computer it is for: crate::api::events)
            | Self::Relay { .. }
            | Self::Quota { .. } => true,
            Self::Im { .. }
            | Self::RemoteHost { .. }
            | Self::RemoteHosts { .. }
            | Self::UsageSettings { .. }
            | Self::Relayed { .. } => false,
        }
    }
}
