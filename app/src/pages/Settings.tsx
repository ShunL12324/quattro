// What the boss sets on this computer: the light, notifications, WeChat, which engines can be used, and the core.
import type { Engine, EngineInfo, WeChat, WeChatAct, WeChatState } from "@quattro/contract";
import {
  Button,
  Choice,
  Dialog,
  Notice,
  Page,
  QrCode,
  Ready,
  setTheme,
  SettingForm,
  SettingGroup,
  SettingRow,
  Settings as SettingsColumn,
  Switch,
  TextInput,
  Value,
} from "@quattro/kit";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAbout, useActions, useConnection, useEngines, useText, useWorkingCount, whyNot } from "../hooks.tsx";
import { notificationsAllowed } from "../notify.ts";
import { type Prefs, setPrefs, usePrefs } from "../prefs.ts";
import { checkForUpdate, installUpdate, isUpdatable, useUpdate } from "../updater.ts";
import { ENGINE_NAMES, engineInfo, ENGINES } from "./members.ts";
import { unusableWhy } from "./trouble.ts";

const WECHAT_POLL_MS = 1000;

function isConnectingState(state: WeChatState | undefined): boolean {
  return state === "starting" || state === "scan" || state === "confirm" || state === "code";
}

/** The time, looked at again twice a minute. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Whether notifications are on here but refused by the computer; looked at again when the boss comes back. */
function useNotifyBlocked(on: boolean): boolean {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (!on) return;
    let active = true;
    const look = () =>
      void notificationsAllowed().then((ok) => {
        if (active) setBlocked(!ok);
      });
    look();
    window.addEventListener("focus", look);
    return () => {
      active = false;
      window.removeEventListener("focus", look);
    };
  }, [on]);
  return on && blocked;
}

function DisconnectWeChatDialog({
  live,
  busy,
  onConfirm,
  onClose,
}: {
  live: boolean;
  busy: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useText();
  const [error, setError] = useState<string>();
  const confirm = () => {
    if (!live || busy) return;
    setError(undefined);
    void onConfirm().then(onClose, (err: unknown) => setError(whyNot(err, t)));
  };
  return (
    <Dialog
      title={t.wechat.disconnectTitle}
      onClose={onClose}
      onSubmit={confirm}
      actions={
        <>
          <Button onClick={onClose}>{t.settings.cancel}</Button>
          <Button tone="primary" disabled={!live || busy} onClick={confirm}>
            {t.wechat.disconnect}
          </Button>
        </>
      }
    >
      <Notice>{t.wechat.disconnectConfirm}</Notice>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

/** WeChat notifications and replies: connect by QR code, toggle on/off, or disconnect. */
function WeChatGroup() {
  const t = useText();
  const actions = useActions();
  const live = useConnection().state === "live";
  const [wechat, setWeChat] = useState<WeChat | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [askingDisconnect, setAskingDisconnect] = useState(false);
  const seqRef = useRef(0);

  const applyWeChat = useCallback((next: WeChat) => {
    setWeChat((prev) => {
      if (prev?.state !== next.state && next.state !== "code") setCode("");
      return next;
    });
  }, []);

  // Load when Settings opens (and when core reconnects) and refresh on window focus.
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    const load = () => {
      const seq = ++seqRef.current;
      void actions
        .getWeChat(controller.signal)
        .then((next) => {
          if (!controller.signal.aborted && seq === seqRef.current && next) applyWeChat(next);
        })
        .catch(() => {
          // aborted or transient error
        });
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      controller.abort();
      window.removeEventListener("focus", load);
    };
  }, [actions, applyWeChat, live]);

  // Poll once a second while connecting (`starting`, `scan`, `confirm`, `code`).
  const polling = live && isConnectingState(wechat?.state);
  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const seq = ++seqRef.current;
      void actions
        .getWeChat(controller.signal)
        .then((next) => {
          if (controller.signal.aborted) return;
          if (seq === seqRef.current && next) applyWeChat(next);
          if (!next || isConnectingState(next.state)) timer = setTimeout(tick, WECHAT_POLL_MS);
        })
        .catch(() => {
          if (!controller.signal.aborted) timer = setTimeout(tick, WECHAT_POLL_MS);
        });
    };
    timer = setTimeout(tick, WECHAT_POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [actions, applyWeChat, polling]);

  const send = useCallback(
    async (act: WeChatAct): Promise<boolean> => {
      if (!live || busy) return false;
      setBusy(true);
      setActionError(null);
      const seq = ++seqRef.current;
      try {
        const next = await actions.setWeChat(act);
        if (seq === seqRef.current) applyWeChat(next);
        return true;
      } catch (err: unknown) {
        if (seq === seqRef.current) setActionError(whyNot(err, t));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [actions, applyWeChat, busy, live, t],
  );

  const disconnect = useCallback(async () => {
    if (!live || busy) return;
    setBusy(true);
    setActionError(null);
    const seq = ++seqRef.current;
    try {
      const next = await actions.setWeChat({ do: "disconnect" });
      if (seq === seqRef.current) applyWeChat(next);
    } finally {
      setBusy(false);
    }
  }, [actions, applyWeChat, busy, live]);

  const submitCode = useCallback(() => {
    const trimmed = code.trim();
    if (!trimmed) return;
    void send({ do: "code", code: trimmed });
  }, [code, send]);

  if (!wechat) return null;

  const { state } = wechat;

  return (
    <SettingGroup title={t.wechat.title}>
      {(state === "none" || state === "expired") && t.wechat.oldQuattroNote && (
        <Notice>{t.wechat.oldQuattroNote}</Notice>
      )}

      {state === "none" && (
        <SettingRow label={t.wechat.connectLabel} note={t.wechat.connectNote}>
          <Button tone="primary" disabled={!live || busy} onClick={() => void send({ do: "connect", lang: t.locale })}>
            {t.wechat.connect}
          </Button>
        </SettingRow>
      )}

      {state === "starting" && (
        <SettingRow label={t.wechat.starting} note={t.wechat.startingNote}>
          <Button disabled={!live || busy} onClick={() => void send({ do: "cancel" })}>
            {t.wechat.cancel}
          </Button>
        </SettingRow>
      )}

      {state === "scan" && (
        <>
          <SettingRow label={t.wechat.scan} note={t.wechat.scanNote}>
            <Button disabled={!live || busy} onClick={() => void send({ do: "cancel" })}>
              {t.wechat.cancel}
            </Button>
          </SettingRow>
          {wechat?.qr && <QrCode svg={wechat.qr} alt={t.wechat.qrAlt} />}
        </>
      )}

      {state === "confirm" && (
        <SettingRow label={t.wechat.confirm} note={t.wechat.confirmNote}>
          <Button disabled={!live || busy} onClick={() => void send({ do: "cancel" })}>
            {t.wechat.cancel}
          </Button>
        </SettingRow>
      )}

      {state === "code" && (
        <>
          <SettingRow label={t.wechat.code} note={t.wechat.codeNote}>
            <Button disabled={!live || busy} onClick={() => void send({ do: "cancel" })}>
              {t.wechat.cancel}
            </Button>
          </SettingRow>
          <SettingForm onSubmit={submitCode}>
            <TextInput
              label={t.wechat.codeInput}
              value={code}
              placeholder={t.wechat.codePlaceholder}
              autoFocus
              onChange={setCode}
            />
            <Button tone="primary" disabled={!live || busy || !code.trim()} onClick={submitCode}>
              {t.wechat.submitCode}
            </Button>
          </SettingForm>
        </>
      )}

      {(state === "on" || state === "off") && (
        <>
          <SettingRow label={t.wechat.enabled} note={t.wechat.usage}>
            <Switch
              label={t.wechat.enabled}
              checked={state === "on"}
              disabled={!live || busy}
              onChange={(checked) => void send(checked ? { do: "on", lang: t.locale } : { do: "off" })}
            />
          </SettingRow>
          {state === "on" && (wechat?.waits ?? 0) > 0 && <Notice tone="warn">{t.wechat.waits(wechat!.waits)}</Notice>}
          <SettingRow label={t.wechat.disconnect} note={t.wechat.disconnectNote}>
            <Button disabled={!live || busy} onClick={() => setAskingDisconnect(true)}>
              {t.wechat.disconnect}
            </Button>
          </SettingRow>
        </>
      )}

      {state === "expired" && (
        <SettingRow label={t.wechat.expired} note={t.wechat.expiredNote}>
          <Button tone="primary" disabled={!live || busy} onClick={() => void send({ do: "connect", lang: t.locale })}>
            {t.wechat.reconnect}
          </Button>
        </SettingRow>
      )}

      {wechat?.error && <Notice tone="error">{wechat.error}</Notice>}
      {actionError && <Notice tone="error">{actionError}</Notice>}

      {askingDisconnect && (
        <DisconnectWeChatDialog
          live={live}
          busy={busy}
          onConfirm={disconnect}
          onClose={() => setAskingDisconnect(false)}
        />
      )}
    </SettingGroup>
  );
}

function StopDialog({ onClose }: { onClose: () => void }) {
  const t = useText();
  const actions = useActions();
  const working = useWorkingCount();
  const live = useConnection().state === "live";
  const [error, setError] = useState<string>();
  const stop = () => {
    if (!live) return;
    setError(undefined);
    actions.stopCore().then(onClose, (err: unknown) => setError(whyNot(err, t)));
  };
  return (
    <Dialog
      title={t.settings.stopTitle}
      onClose={onClose}
      onSubmit={stop}
      actions={
        <>
          <Button onClick={onClose}>{t.settings.cancel}</Button>
          <Button tone="primary" disabled={!live} onClick={stop}>
            {t.settings.stop}
          </Button>
        </>
      }
    >
      <Notice>{working ? t.settings.stopWorking(working) : t.settings.stopIdle}</Notice>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

/** The core: what it is, and the switch to end it. */
function CoreGroup() {
  const t = useText();
  const actions = useActions();
  const about = useAbout();
  const working = useWorkingCount();
  const { state } = useConnection();
  const now = useNow();
  const [asking, setAsking] = useState(false);

  return (
    <SettingGroup title={t.settings.core}>
      {about && (
        <>
          <SettingRow label={t.settings.version}>
            <Value>{about.version}</Value>
          </SettingRow>
          <SettingRow label={t.settings.home}>
            <Value>{about.home}</Value>
          </SettingRow>
        </>
      )}
      {state === "stopped" ? (
        <SettingRow label={t.settings.stopped} note={t.settings.stoppedNote}>
          <Button tone="primary" onClick={actions.reconnect}>
            {t.settings.start}
          </Button>
        </SettingRow>
      ) : (
        <>
          {about && (
            <SettingRow label={t.settings.running}>
              <Value>{t.settings.formatFor(now - about.started_at)}</Value>
            </SettingRow>
          )}
          <SettingRow label={t.settings.working}>
            <Value>{t.settings.people(working)}</Value>
          </SettingRow>
          <SettingRow label={t.settings.stop} note={t.settings.stopNote}>
            <Button disabled={state !== "live"} onClick={() => setAsking(true)}>
              {state === "stopping" ? t.settings.stopping : t.settings.stop}
            </Button>
          </SettingRow>
        </>
      )}
      {asking && <StopDialog onClose={() => setAsking(false)} />}
    </SettingGroup>
  );
}

/** The app's own version, and a newer one if there is. */
function UpdateRow() {
  const t = useText().settings.update;
  const state = useUpdate();
  if (!isUpdatable()) return null;
  const says = {
    idle: undefined,
    checking: t.checking,
    latest: t.latest,
    "none-yet": t.noneYet,
    restarting: t.restarting,
    "check-failed": t.checkFailed,
    "install-failed": t.installFailed,
    ready: state.kind === "ready" ? t.installNote(state.update.version) : undefined,
    downloading: t.downloading(state.kind === "downloading" ? state.percent : null),
  }[state.kind];
  const busy = state.kind === "checking" || state.kind === "downloading" || state.kind === "restarting";
  return (
    <SettingRow label={t.label} note={says}>
      {state.kind === "ready" ? (
        <Button tone="primary" onClick={() => void installUpdate(state.update)}>
          {t.install}
        </Button>
      ) : (
        <Button disabled={busy} onClick={() => void checkForUpdate()}>
          {/* (looks again first: what did not work may have been replaced) */}
          {state.kind === "check-failed" || state.kind === "install-failed" ? t.retry : t.check}
        </Button>
      )}
    </SettingRow>
  );
}

/** Whether an engine can be used; if not, why and what to do, and its own words on a click. */
function EngineRow({ engine, info }: { engine: Engine; info?: EngineInfo }) {
  const t = useText();
  const [own, setOwn] = useState(false);
  if (!info?.missing) {
    return <SettingRow label={ENGINE_NAMES[engine]}>{info && <Ready ok>{t.settings.ready}</Ready>}</SettingRow>;
  }
  const { what, todo } = unusableWhy(info.missing, t.settings.unusable);
  return (
    <>
      <SettingRow label={ENGINE_NAMES[engine]} note={todo}>
        <Ready ok={false}>
          <Button onClick={() => setOwn(!own)}>{own ? t.stop.ownClose : t.stop.own}</Button> {what}
        </Ready>
      </SettingRow>
      {own && <Notice>{info.missing}</Notice>}
    </>
  );
}

export function Settings() {
  const t = useText();
  const prefs = usePrefs();
  const engines = useEngines();
  const blocked = useNotifyBlocked(prefs.notify);

  const light = (theme: Prefs["theme"]) => {
    setPrefs({ theme });
    setTheme(theme);
  };

  return (
    <Page title={t.settings.title}>
      <SettingsColumn>
        <SettingGroup title={t.settings.app}>
          <SettingRow label={t.settings.theme}>
            <Choice
              label={t.settings.theme}
              value={prefs.theme}
              options={(["system", "light", "dark"] as const).map((v) => ({ value: v, label: t.settings.themes[v] }))}
              onChange={light}
            />
          </SettingRow>
          <SettingRow label={t.settings.notify} note={blocked ? t.settings.notifyBlocked : t.settings.notifyNote}>
            <Switch
              label={t.settings.notify}
              checked={prefs.notify && !blocked}
              onChange={(notify) => setPrefs({ notify })}
            />
          </SettingRow>
          <UpdateRow />
        </SettingGroup>
        <WeChatGroup />
        <SettingGroup title={t.settings.engines}>
          {ENGINES.map((e) => (
            <EngineRow key={e} engine={e} info={engineInfo(engines, e)} />
          ))}
        </SettingGroup>
        <CoreGroup />
      </SettingsColumn>
    </Page>
  );
}
