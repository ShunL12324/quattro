// What the boss sets on this computer: the light, notifications, which engines can be used, and the core.
import {
  Button,
  Choice,
  Dialog,
  Notice,
  Page,
  Ready,
  setTheme,
  SettingGroup,
  SettingRow,
  Settings as SettingsColumn,
  Switch,
  Value,
} from "@quattro/kit";
import { useEffect, useState } from "react";

import { useAbout, useActions, useConnection, useEngines, useText, useWorkingCount, whyNot } from "../hooks.tsx";
import { notificationsAllowed } from "../notify.ts";
import { type Prefs, setPrefs, usePrefs } from "../prefs.ts";
import { checkForUpdate, installUpdate, isUpdatable, useUpdate } from "../updater.ts";
import { ENGINE_NAMES, engineInfo, ENGINES } from "./members.ts";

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
        <SettingGroup title={t.settings.engines}>
          {ENGINES.map((e) => {
            const info = engineInfo(engines, e);
            return (
              <SettingRow key={e} label={ENGINE_NAMES[e]}>
                {info && <Ready ok={!info.missing}>{info.missing ?? t.settings.ready}</Ready>}
              </SettingRow>
            );
          })}
        </SettingGroup>
        <CoreGroup />
      </SettingsColumn>
    </Page>
  );
}
