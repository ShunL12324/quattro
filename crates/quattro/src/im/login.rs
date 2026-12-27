//! Channel status, sign-in flow, language setting and group binding for IM channels.

use std::sync::Arc;

use anyhow::{Context, Result};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::channel::{Auth, LoginStep};
use super::inbox::spawn_poller;
use super::outbox::{can_push, flush};
use super::{lock, ms};
use crate::app::App;
use crate::model::{Event, Group};

/// A login in progress (shown in the app's settings).
#[derive(Default)]
pub(super) struct Login {
    step: Option<LoginStep>,
    error: Option<String>,
    code: Option<mpsc::UnboundedSender<String>>,
    cancel: Option<CancellationToken>,
}

// ---------------------------------------------------------------- status

/// A channel as the app shows it.
#[derive(Serialize)]
pub struct Status {
    pub id: &'static str,
    pub name: &'static str,
    pub logged_in: bool,
    /// The login expired: scan again.
    pub stale: bool,
    /// The boss has written within the window, so pushes go out.
    pub window_open: bool,
    /// When the window closes (epoch ms).
    pub window_ends_at: Option<i64>,
    pub sent: i64,
    pub budget: Option<i64>,
    /// Pushes held until the boss writes again.
    pub held: i64,
    pub focus: Option<i64>,
    pub groups: Vec<i64>,
    pub lang: String,
    pub login: Option<Value>,
}

pub fn status(app: &App) -> Result<Vec<Status>> {
    let hub = &app.im;
    let mut out = vec![];
    for ch in &hub.channels {
        let id = ch.id();
        let (st, groups, held) = {
            let db = app.db();
            (db.channel_state(id)?, db.channel_groups(id)?, db.outbox_count(id)?)
        };
        let caps = ch.caps();
        let ends = match (st.last_inbound_at, caps.reply_window) {
            (Some(at), Some(w)) => Some(at + ms(w)),
            _ => None,
        };
        let login = lock(&hub.logins)
            .get(id)
            .map(|l| json!({ "step": l.step, "error": l.error, "active": l.cancel.is_some() }));
        out.push(Status {
            id,
            name: ch.name(),
            logged_in: st.auth.is_some(),
            stale: st.stale,
            window_open: can_push(&st, ch.as_ref()),
            window_ends_at: ends,
            sent: st.sent,
            budget: caps.pushes_per_inbound.map(i64::from),
            held,
            focus: st.focus,
            groups: groups.iter().map(|g| g.id).collect(),
            lang: st.lang.clone(),
            login,
        });
    }
    Ok(out)
}

pub(super) fn emit_status(app: &App) {
    if let Ok(s) = status(app) {
        app.emit(Event::Im { channels: serde_json::to_value(s).unwrap_or_default() });
    }
}

// ---------------------------------------------------------------- settings from the app

/// Starts polling every logged-in channel (daemon start).
pub fn start(app: &Arc<App>) {
    for ch in &app.im.channels {
        let logged_in = app.db().channel_state(ch.id()).is_ok_and(|s| s.auth.is_some() && !s.stale);
        if logged_in {
            spawn_poller(app, ch.clone());
        }
    }
}

/// Begins a login: the app shows the QR code and the steps (`Event::Im`).
pub fn begin_login(app: &Arc<App>, id: &str) -> Result<()> {
    let ch = app.im.channel(id)?;
    let cid = ch.id();
    let (steps_tx, mut steps_rx) = mpsc::unbounded_channel();
    let (code_tx, code_rx) = mpsc::unbounded_channel();
    let cancel = CancellationToken::new();
    if let Some(old) = lock(&app.im.logins)
        .insert(cid, Login { step: None, error: None, code: Some(code_tx), cancel: Some(cancel.clone()) })
        && let Some(c) = old.cancel
    {
        c.cancel();
    }
    // the steps, as they come, to the app
    let a = app.clone();
    tokio::spawn(async move {
        while let Some(step) = steps_rx.recv().await {
            if let Some(l) = lock(&a.im.logins).get_mut(cid) {
                l.step = Some(step);
            }
            emit_status(&a);
        }
    });
    let a = app.clone();
    tokio::spawn(async move {
        let result = tokio::select! {
            r = ch.login(steps_tx, code_rx) => Some(r),
            () = cancel.cancelled() => None,
        };
        let Some(result) = result else { return };
        let error = match result {
            Ok(auth) => match logged_in(&a, cid, auth) {
                Ok(()) => {
                    // what waited for the login (it stays held if the channel wants a message first)
                    if let Err(e) = flush(&a, ch.as_ref()).await {
                        eprintln!("quattro: {cid}: what was held for the login: {e:#}");
                    }
                    spawn_poller(&a, ch.clone());
                    None
                }
                Err(e) => Some(format!("{e:#}")),
            },
            Err(e) => Some(format!("{e:#}")),
        };
        {
            let mut logins = lock(&a.im.logins);
            match &error {
                None => {
                    logins.remove(cid);
                }
                Some(e) => {
                    let l = logins.entry(cid).or_default();
                    l.error = Some(e.clone());
                    l.cancel = None;
                    l.code = None;
                }
            }
        }
        emit_status(&a);
    });
    emit_status(app);
    Ok(())
}

fn logged_in(app: &App, id: &str, auth: Auth) -> Result<()> {
    let db = app.db();
    let mut st = db.channel_state(id)?;
    // another account starts its own stream
    if st.owner.as_deref() != Some(auth.owner.as_str()) {
        st.cursor.clear();
        st.reply_token = None;
        st.last_inbound_at = None;
        st.recent.clear();
        db.im_forget(id)?;
    }
    st.auth = Some(auth.data);
    st.owner = Some(auth.owner);
    st.stale = false;
    st.window_closed = false;
    st.sent = 0;
    db.save_channel_state(&st)
}

/// A code the channel asked for while logging in.
pub fn submit_code(app: &App, id: &str, code: &str) -> Result<()> {
    let tx = lock(&app.im.logins).get(id).and_then(|l| l.code.clone()).context("no login waits for a code")?;
    tx.send(code.to_string()).ok().context("the login has ended")
}

pub fn cancel_login(app: &App, id: &str) {
    if let Some(l) = lock(&app.im.logins).remove(id)
        && let Some(c) = l.cancel
    {
        c.cancel();
    }
    emit_status(app);
}

/// Logs out: the channel stops listening; its groups stay on it for the next login.
pub fn logout(app: &App, id: &str) -> Result<()> {
    if let Some(t) = lock(&app.im.pollers).remove(id) {
        t.cancel();
    }
    let db = app.db();
    let mut st = db.channel_state(id)?;
    st.auth = None;
    st.reply_token = None;
    st.stale = false;
    db.save_channel_state(&st)?;
    drop(db);
    emit_status(app);
    Ok(())
}

/// The language the channel speaks in (the app's).
pub fn set_lang(app: &App, id: &str, lang: &str) -> Result<()> {
    let db = app.db();
    let mut st = db.channel_state(id)?;
    if st.lang != lang {
        st.lang = lang.to_string();
        db.save_channel_state(&st)?;
    }
    Ok(())
}

/// Puts a group on a channel (or none). It leaves any other channel; a channel without a focused
/// group gets this one; a focused group that leaves hands the focus to another group still on it.
pub fn bind(app: &App, project_id: i64, channel: Option<&str>) -> Result<Group> {
    if app.parent_project_id(project_id).is_some() {
        anyhow::bail!("a thread is on its project's channel; change it there");
    }
    if let Some(c) = channel {
        app.im.channel(c)?;
    }
    let db = app.db();
    let before = db.group(project_id)?.im_channel;
    let g = db.set_group_channel(project_id, channel)?;
    if let Some(old) = before.as_deref().filter(|o| Some(*o) != channel) {
        let mut st = db.channel_state(old)?;
        if st.focus == Some(project_id) {
            st.focus = db.channel_groups(old)?.first().map(|g| g.id);
            db.save_channel_state(&st)?;
        }
    }
    if let Some(c) = channel {
        let mut st = db.channel_state(c)?;
        if st.focus.is_none() {
            st.focus = Some(project_id);
            db.save_channel_state(&st)?;
        }
    }
    drop(db);
    app.emit(Event::Group { group: g.clone() });
    emit_status(app);
    Ok(g)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::app::Config;
    use crate::im::channel::Channel;
    use crate::im::tests::Fake;
    use crate::im::{Pushed, TEST_CHANNELS, push, remote};
    use crate::store::{MessageExtra, RemoteFocus, Store};

    /// While the login is expired a push waits, and goes out once with the next login; after a
    /// logout it is not kept.
    #[tokio::test]
    async fn a_push_waits_for_an_expired_login() {
        let ch = Arc::new(Fake { refuse: "never", sent: Default::default(), files: Default::default() });
        TEST_CHANNELS.with(|c| *c.borrow_mut() = Some(vec![ch.clone() as Arc<dyn Channel>]));
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        TEST_CHANNELS.with(|c| *c.borrow_mut() = None);
        let g = app.db().create_group("work", &home.path().to_string_lossy()).unwrap().id;
        let claude = crate::store::MemberConfig { engine: Some("claude".into()), ..Default::default() };
        app.db().create_member(g, "lead", true, &claude).unwrap();
        bind(&app, g, Some("wechat")).unwrap();
        {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            st.stale = true;
            db.save_channel_state(&st).unwrap();
        }
        let f = RemoteFocus {
            host: 2,
            group: 5,
            name: "far".into(),
            computer: "Mac".into(),
            project_id: None,
            threads: false,
            split: false,
            tasks: false,
        };
        let news = |text: &str| app.post(g, "lead", text, &MessageExtra { im: true, ..Default::default() }).unwrap();
        let (here, there) = (news("from here"), news("from there"));
        assert_eq!(push(&app, g, &here).await.unwrap(), Pushed::Held);
        assert_eq!(remote::push(&app, "wechat", &f, None, &there).await.unwrap(), Pushed::Held);
        assert!(ch.sent.lock().unwrap().is_empty());

        begin_login(&app, "wechat").unwrap();
        tokio::time::timeout(Duration::from_secs(15), async {
            while app.db().outbox_count("wechat").unwrap() > 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("sent with the login");
        let sent = ch.sent.lock().unwrap().join("\n");
        assert_eq!((sent.matches("from here").count(), sent.matches("from there").count()), (1, 1), "{sent}");

        logout(&app, "wechat").unwrap();
        assert_eq!(push(&app, g, &news("later")).await.unwrap(), Pushed::LoggedOut);
        assert_eq!(remote::push(&app, "wechat", &f, None, &there).await.unwrap(), Pushed::LoggedOut);
        assert_eq!(app.db().outbox_count("wechat").unwrap(), 0);
    }
}
