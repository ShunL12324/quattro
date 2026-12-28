//! IM channels: the boss chats with groups from an IM app (WeChat first).
//!
//! - A group is on at most one channel (`groups.im_channel`); a channel serves any number of
//!   groups. What the boss types on a channel goes to the channel's focused group (the last one
//!   picked with `/N`); `/N text` sends to group N.
//! - From the IM the boss talks to the lead: a message goes to the lead (and to a member it
//!   names). Groups are not mirrored: the lead pushes what the boss needs (`quattro say --im`,
//!   `quattro ask --im`), every push labelled with its group.
//! - A channel may limit pushes (WeChat: about 10 per message from the boss, within 24 h). A push
//!   it does not take is held (`im_outbox`) and sent when the boss writes again ("." sends only
//!   that).
//! - The daemon polls each logged-in channel; the cursor, reply token and budget live in
//!   `im_channels`, so a restart or a handover to a newer daemon continues where it was.
//!
//! - In a project with threads the text finds its chat by itself (`threads`): a quote, `+ text`, or
//!   what the talk was about; one line back says where it went.
//!
//! The protocol of each IM lives in its driver (`Channel`); this hub is the same for all.

pub mod channel;
mod inbox;
mod login;
mod outbox;
pub mod remote;
pub(crate) mod text;
mod threads;
pub mod wechat;

use std::collections::HashMap;
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use anyhow::{Context, Result};
use tokio_util::sync::CancellationToken;

use self::channel::{Auth, Channel, Inbound};
use self::login::Login;
pub use self::login::{begin_login, bind, cancel_login, logout, set_lang, start, status, submit_code};
#[cfg(test)]
pub use self::outbox::Pushed;
use self::outbox::can_push;
pub use self::outbox::{passed_on, push, settle};
pub use self::threads::facts_text;
use crate::app::App;
use crate::daemon::lock::lock;
use crate::model::{Group, Message};
use crate::store::{ChannelState, RemoteFocus};

/// The channels Quattro knows and what is going on with them.
pub struct Hub {
    channels: Vec<Arc<dyn Channel>>,
    logins: Mutex<HashMap<&'static str, Login>>,
    stash: Mutex<HashMap<&'static str, Vec<(SystemTime, Inbound)>>>,
    pollers: Mutex<HashMap<&'static str, CancellationToken>>,
    /// One push at a time per daemon (the budget is counted in order).
    send_lock: tokio::sync::Mutex<()>,
    /// One [`flush`] at a time (a login can meet a message): each held push goes out once.
    flushing: tokio::sync::Mutex<()>,
    /// Pushes going out now (a handover lets them finish).
    pub sending: AtomicUsize,
}

// Channels a test puts in place of the real ones, for the apps made on its thread.
#[cfg(test)]
thread_local! {
    pub(crate) static TEST_CHANNELS: std::cell::RefCell<Option<Vec<Arc<dyn Channel>>>> =
        const { std::cell::RefCell::new(None) };
}

impl Default for Hub {
    fn default() -> Self {
        let channels: Vec<Arc<dyn Channel>> = vec![Arc::new(wechat::WeChat::new())];
        #[cfg(test)]
        let channels = TEST_CHANNELS.with(|c| c.borrow().clone()).unwrap_or(channels);
        Self {
            channels,
            logins: Mutex::default(),
            stash: Mutex::default(),
            pollers: Mutex::default(),
            send_lock: tokio::sync::Mutex::new(()),
            flushing: tokio::sync::Mutex::new(()),
            sending: AtomicUsize::new(0),
        }
    }
}

/// Whether `id` names an IM channel Quattro has (a paired computer's claim is checked against it).
pub fn known(app: &App, id: &str) -> bool {
    app.im.channel(id).is_ok()
}

impl Hub {
    fn channel(&self, id: &str) -> Result<Arc<dyn Channel>> {
        self.channels.iter().find(|c| c.id() == id).cloned().with_context(|| format!("no IM channel {id:?}"))
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn ms(d: std::time::Duration) -> i64 {
    i64::try_from(d.as_millis()).unwrap_or(i64::MAX)
}

fn auth_of(st: &ChannelState) -> Option<Auth> {
    Some(Auth { data: st.auth.clone()?, owner: st.owner.clone()? })
}

/// A chat the boss writes to from a channel: one here, or one on a paired computer.
#[derive(Clone, Debug)]
enum Target {
    Here(Group),
    There(RemoteFocus),
}

impl Target {
    fn label(&self) -> String {
        match self {
            Self::Here(g) => label(g),
            Self::There(f) => remote::label(f),
        }
    }
}

/// What the boss writes to a group with: a thread's push is answered in its project's main chat.
fn key(g: &Group) -> String {
    g.project_id.unwrap_or(g.id).to_string()
}

fn label(g: &Group) -> String {
    format!("#{} {}", key(g), g.name)
}

// ---------------------------------------------------------------- for the lead's prompt

/// The boss is away on IM: the boss's latest message in the group (in any chat of its project, with
/// threads) came from the group's channel,
/// or from the IM of a paired computer (crate::im::remote).
pub fn boss_away(app: &App, g: &Group) -> bool {
    away_on_im(g, app.db().last_boss_word(g.id).ok().flatten().as_ref())
}

fn away_on_im(g: &Group, last: Option<&Message>) -> bool {
    let Some(m) = last else { return false };
    if from_device(m).is_some() {
        return true;
    }
    let via = m.meta.as_ref().and_then(|v| v["via"].as_str());
    g.im_channel.as_deref().is_some_and(|cid| via == Some(cid))
}

/// The paired computer and channel a boss's message was written on (crate::im::remote).
pub fn from_device(m: &Message) -> Option<(i64, String)> {
    let meta = m.meta.as_ref()?;
    Some((meta["device_id"].as_i64()?, meta["via"].as_str()?.to_string()))
}

/// The paired computer and channel the boss's latest message in the group was written on.
fn boss_device(app: &App, g: &Group) -> Option<(i64, String)> {
    app.db().last_boss_word(g.id).ok().flatten().as_ref().and_then(from_device)
}

fn boss_line(g: &Group, last: Option<&Message>, channel: &str) -> String {
    if away_on_im(g, last) {
        return format!(
            "AWAY ON {} → answers/reports to boss MUST use `--im` (plain `say` is unseen)",
            channel.to_uppercase()
        );
    }
    let elapsed = last
        .filter(|m| m.meta.as_ref().and_then(|meta| meta["via"].as_str()).is_none())
        .map(|m| crate::work::right_now::ago(&m.created_at))
        .unwrap_or_default();
    let when = match elapsed.as_str() {
        "" => "last app message time unknown".into(),
        "0m" => "last wrote in the app less than a minute ago".into(),
        _ => format!("last wrote in the app {elapsed} ago"),
    };
    format!(
        "at desktop app ({when}; see `## Boss` if remote). Reply in the app without `--im`. After a long silence, you may send one push for a result or problem the boss is waiting for."
    )
}

/// The channel block of the lead's wake prompt: where the boss is reachable, and whether the
/// boss is away on it (then the boss sees only what is pushed).
pub fn prompt_block(app: &App, g: &Group) -> Option<String> {
    let last = app.db().last_boss_word(g.id).ok().flatten();
    let last = last.as_ref();
    let Some(cid) = g.im_channel.as_deref().filter(|_| last.and_then(from_device).is_none()) else {
        return device_block(app, g, last);
    };
    let ch = app.im.channel(cid).ok()?;
    let db = app.db();
    let st = db.channel_state(cid).ok()?;
    let reachable = if st.auth.is_none() {
        "logged out (pushes blocked)"
    } else if st.stale {
        "login expired; pushes held until boss logs in again"
    } else if can_push(&st, ch.as_ref()) {
        "pushes go out"
    } else {
        "pushes held until boss writes on IM"
    };
    let budget = ch
        .caps()
        .pushes_per_inbound
        .map(|b| format!(", {}/{b} pushes left for the boss's last message", (i64::from(b) - st.sent).max(0)))
        .unwrap_or_default();
    let boss = boss_line(g, last, ch.name());
    Some(format!(
        "## IM\n- {}: {reachable}{budget}; plain text{}\n- boss: {boss}\n",
        ch.name(),
        if ch.caps().plain_text { "" } else { " or markdown" }
    ))
}

/// The IM block for a group on no channel here whose boss writes from a paired computer's IM: the
/// lead's pushes go there (crate::im::remote).
fn device_block(app: &App, g: &Group, last: Option<&Message>) -> Option<String> {
    let (device, via) = app.db().boss_im_device_of(g.id).ok()??;
    let computer = app.remote.device_name(device)?;
    let channel = app.im.channel(&via).ok()?.name();
    let boss = boss_line(g, last, channel);
    Some(format!(
        "## IM
- {channel} on the paired computer {computer}: `--im` pushes are relayed there (its push limits apply; held while it is offline); plain text
- boss: {boss}
"
    ))
}

#[cfg(test)]
pub(super) mod tests {
    use std::collections::VecDeque;
    use std::time::Duration;

    use futures_util::future::BoxFuture;
    use tokio::sync::mpsc;

    use super::channel::{LoginStep, Outbound, PollError, SendError};
    use super::inbox::receive;
    use super::*;
    use crate::store::MessageExtra;

    /// A channel that takes every push except those for one group (its window closed for it).
    pub(in crate::im) struct Fake {
        pub refuse: &'static str,
        pub sent: Mutex<Vec<String>>,
        /// What becomes of the next files; those after them arrive.
        pub files: Mutex<VecDeque<SendError>>,
    }

    impl Channel for Fake {
        fn id(&self) -> &'static str {
            "wechat"
        }
        fn name(&self) -> &'static str {
            "Fake"
        }
        fn caps(&self) -> channel::Caps {
            channel::Caps {
                plain_text: true,
                max_text: 4000,
                pushes_per_inbound: None,
                reply_window: None,
                max_file_bytes: 10,
            }
        }
        fn login(
            &self,
            _: mpsc::UnboundedSender<LoginStep>,
            _: mpsc::UnboundedReceiver<String>,
        ) -> BoxFuture<'_, Result<Auth>> {
            Box::pin(async { Ok(Auth { data: serde_json::json!({}), owner: "boss".into() }) })
        }
        fn poll<'a>(&'a self, _: &'a Auth, _: &'a str) -> BoxFuture<'a, Result<channel::Batch, PollError>> {
            Box::pin(std::future::pending())
        }
        fn send<'a>(&'a self, _: &'a Auth, _: &'a str, item: Outbound) -> BoxFuture<'a, Result<(), SendError>> {
            Box::pin(async move {
                let Outbound::Text(t) = item else {
                    return self.files.lock().unwrap().pop_front().map_or(Ok(()), Err);
                };
                if t.contains(self.refuse) {
                    return Err(SendError::WindowClosed);
                }
                self.sent.lock().unwrap().push(t);
                Ok(())
            })
        }
        fn fetch<'a>(&'a self, _: &'a Auth, _: &'a channel::MediaRef) -> BoxFuture<'a, Result<Vec<u8>>> {
            Box::pin(std::future::pending())
        }
    }

    /// The boss on this computer's IM uses a group on a paired computer as one here: listed as
    /// `/H.G`, picked, written to (a letter answers its decision), and the lead's `--im` there is
    /// relayed back and pushed here, then taken off the host's queue.
    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "keep the paired hosts and their changing conversation state in one test scenario"
    )]
    fn groups_on_a_paired_computer() {
        let fake = Arc::new(Fake { refuse: "never", sent: Default::default(), files: Default::default() });
        TEST_CHANNELS.with(|c| *c.borrow_mut() = Some(vec![fake.clone() as Arc<dyn Channel>]));
        crate::remote::host::tests::with_pair(async |pair| {
            let (host, guest) = (pair.host.clone(), pair.guest.clone());
            {
                let db = guest.db();
                let mut st = db.channel_state("wechat").unwrap();
                st.auth = Some(serde_json::json!({}));
                st.owner = Some("boss".into());
                st.reply_token = Some("t".into());
                st.lang = "en".into();
                db.save_channel_state(&st).unwrap();
            }
            let ch = guest.im.channel("wechat").unwrap();
            let mut n = 0;
            let mut say = async |text: &str| {
                n += 1;
                let m = Inbound { id: n.to_string(), from: "boss".into(), text: text.into(), ..Default::default() };
                receive(&guest, ch.as_ref(), m).await.unwrap();
            };
            let last = || fake.sent.lock().unwrap().last().cloned().unwrap_or_default();
            let until = async |what: &dyn Fn() -> bool| {
                tokio::time::timeout(Duration::from_secs(15), async {
                    while !what() {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                })
                .await
                .is_ok()
            };

            say("/list").await;
            assert!(last().contains("/1 g · idle"), "{}", last());
            assert!(last().contains("/1.1 g @ host · idle"), "{}", last());
            say("/1.1").await;
            assert!(last().starts_with("Now in #1.1 g @ host"), "{}", last());

            // written there as the boss, from this computer's channel
            say("hello there").await;
            let m = host.db().last_boss_message(1).unwrap().expect("delivered");
            assert_eq!(m.text, "hello there");
            let meta = m.meta.unwrap();
            assert_eq!((meta["via"].as_str(), meta["device_id"].as_i64()), (Some("wechat"), Some(1)));
            let g = host.db().group(1).unwrap();
            assert!(boss_away(&host, &g));
            assert!(prompt_block(&host, &g).unwrap().contains("AWAY ON FAKE"), "{:?}", prompt_block(&host, &g));

            // the lead's push there comes here
            let report = MessageExtra { im: true, ..MessageExtra::default() };
            let m = host.post(1, "lead", "the report", &report).unwrap();
            assert_eq!(m.meta.as_ref().unwrap()["im"], "wechat");
            assert_eq!(push(&host, 1, &m).await.unwrap(), Pushed::Relayed);
            assert!(until(&|| last().contains("the report")).await, "pushed here");
            assert!(last().starts_with("[#1.1 g @ host · lead]"), "{}", last());
            assert!(until(&|| host.db().relay_held(1).unwrap().is_empty()).await, "taken off the host's queue");

            // a decision there, answered with its letter here
            let ask = MessageExtra {
                ask: true,
                im: true,
                options: vec!["ship".into(), "wait".into()],
                ..MessageExtra::default()
            };
            let asked = host.post(1, "lead", "Release now?", &ask).unwrap();
            assert_eq!(push(&host, 1, &asked).await.unwrap(), Pushed::Relayed);
            assert!(until(&|| last().contains("Release now?")).await);
            say("b").await;
            assert!(host.db().open_asks(1).unwrap().is_empty(), "answered");
            let answer = host.db().last_boss_message(1).unwrap().unwrap();
            assert_eq!(answer.answer.map(|a| (a.ask, a.choice)), Some((asked.id, "B".into())));

            // held here, but answered there: nothing to send, and "." says so
            {
                let db = guest.db();
                let f = db.channel_state("wechat").unwrap().focus_remote.unwrap();
                db.outbox_remote_add("wechat", &f, &asked).unwrap();
            }
            say(".").await;
            assert_eq!(last(), "Nothing held back.");

            // the same held push coming twice while the first is on its way is pushed once
            let api = crate::remote::guest::hosts(&guest).into_iter().find_map(|(_, _, a)| a).unwrap();
            let m = host.post(1, "lead", "pushed once", &report).unwrap();
            let item = serde_json::json!({ "kind": "im", "group": 1, "message": m.id, "via": "wechat" });
            let id = host.db().relay_hold(1, &item).unwrap();
            let ev = serde_json::json!({ "kind": "relay", "id": id, "item": item });
            remote::relayed(guest.clone(), api.clone(), ev.clone());
            remote::relayed(guest.clone(), api.clone(), ev.clone());
            assert!(until(&|| host.db().relay_held(1).unwrap().is_empty()).await);
            remote::relayed(guest.clone(), api.clone(), ev);
            tokio::time::sleep(Duration::from_millis(300)).await;
            let times = fake.sent.lock().unwrap().iter().filter(|t| t.contains("pushed once")).count();
            assert_eq!(times, 1, "pushed once");

            // one that can never be pushed (the message is gone there) is taken off, not retried
            let item = serde_json::json!({ "kind": "im", "group": 1, "message": 99_999, "via": "wechat" });
            let id = host.db().relay_hold(1, &item).unwrap();
            remote::relayed(guest.clone(), api.clone(), serde_json::json!({ "kind": "relay", "id": id, "item": item }));
            assert!(until(&|| host.db().relay_held(1).unwrap().is_empty()).await, "dropped");

            let mut word = host.post(1, crate::model::BOSS, "back at the computer", &MessageExtra::default()).unwrap();
            let prompt = prompt_block(&host, &g).unwrap();
            assert!(prompt.contains("on the paired computer guest"), "{prompt}");
            assert!(prompt.contains("last wrote in the app less than a minute ago"), "{prompt}");
            assert!(prompt.contains("Reply in the app without `--im`"), "{prompt}");
            word.created_at = (chrono::Utc::now() - chrono::Duration::hours(3)).to_rfc3339();
            assert!(boss_line(&g, Some(&word), "fake").contains("last wrote in the app 3h ago"));

            // a group on the host's own channel: the boss's latest message (from here) decides
            host.db().set_group_channel(1, Some("wechat")).unwrap();
            say("from here again").await;
            let g = host.db().group(1).unwrap();
            assert!(boss_away(&host, &g));
            assert!(
                prompt_block(&host, &g).unwrap().contains("on the paired computer guest"),
                "{:?}",
                prompt_block(&host, &g)
            );
            let m = host.post(1, "lead", "back to you", &report).unwrap();
            assert_eq!(m.meta.as_ref().unwrap()["im_device"], 1);
            assert_eq!(push(&host, 1, &m).await.unwrap(), Pushed::Relayed, "not the host's own channel");
            assert!(until(&|| last().contains("back to you")).await);

            // a computer that is not reachable: the boss is told, nothing is sent
            {
                let db = guest.db();
                let mut st = db.channel_state("wechat").unwrap();
                st.focus_remote = Some(RemoteFocus {
                    host: 7,
                    group: 3,
                    name: "far".into(),
                    computer: "Mac".into(),
                    project_id: None,
                    threads: false,
                    split: false,
                    tasks: false,
                });
                db.save_channel_state(&st).unwrap();
            }
            say("anyone?").await;
            assert_eq!(last(), "Not delivered to #7.3 far @ Mac: Mac: not reachable now");
            say("/7.3").await;
            assert_eq!(last(), "No project \"7.3\".");
        });
        TEST_CHANNELS.with(|c| *c.borrow_mut() = None);
    }

    /// A paired computer from before this (its `GET /groups` has no `working`) is told apart.
    #[test]
    fn an_outdated_paired_computer_is_known() {
        let new = vec![serde_json::json!({ "id": 3, "name": "app", "waiting": 1, "working": 2 })];
        let old = vec![serde_json::json!({ "id": 3, "name": "app", "waiting": 1 })];
        assert!(!remote::outdated(&new) && remote::outdated(&old) && !remote::outdated(&[]));
        let (f, working, waiting) = remote::groups_of(2, "Mac", &new).remove(0);
        assert_eq!((remote::label(&f), working, waiting), ("#2.3 app @ Mac".to_string(), Some(2), 1));
        assert_eq!(remote::groups_of(2, "Mac", &old)[0].1, None);
        assert_eq!(remote::parse_key("2.3"), Some((2, 3)));
        assert_eq!(remote::parse_key("23"), None);
    }
}
