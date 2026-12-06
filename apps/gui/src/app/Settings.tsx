// App settings (Ctrl/⌘ ,, the rail's 设置, the palette): updates, appearance (language, theme,
// motion), engines, about. Group settings stay in the group's side panel.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { EngineMark, Icon } from "../design";
import { currentLocale, type LocalePref, LOCALES } from "../i18n";
import { ENGINES, type EngineStatus, errorText, type ImStatus, inTauri } from "../lib/api";
import { fullTime } from "../lib/format";
import { channelName, hoursUntil } from "../lib/im";
import { type MotionPref, setPref, type ThemePref, usePrefs } from "../lib/prefs";
import { actions, useStore } from "../lib/store";
import { checkForUpdate, installUpdate, setAutoUpdate, updatable, useAutoUpdate, useUpdate } from "../lib/updater";
import { Dialog } from "../ui/Dialog";
import { Seg } from "../ui/Seg";
import { Select } from "../ui/Select";

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`switch ${on ? "on" : ""}`}
      onClick={() => onChange(!on)}
    >
      <span className="switch-knob" />
    </button>
  );
}

function Row({ title, help, children }: { title: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="aset-row">
      <div className="aset-row-txt">
        <span className="aset-row-title">{title}</span>
        {help && <span className="aset-row-help">{help}</span>}
      </div>
      <div className="aset-row-ctl">{children}</div>
    </div>
  );
}

function UpdateSection({ version }: { version: string | null }) {
  const { t } = useTranslation("settings");
  const state = useUpdate();
  const auto = useAutoUpdate();
  const busy = state.kind === "checking" || state.kind === "downloading" || state.kind === "restarting";
  const status =
    state.kind === "checking"
      ? t("update.status.checking")
      : state.kind === "latest"
        ? t("update.status.latest", { time: fullTime(new Date(state.at).toISOString()) })
        : state.kind === "ready"
          ? t("update.status.ready", { version: state.update.version })
          : state.kind === "downloading"
            ? state.percent === null
              ? t("update.status.downloading")
              : t("update.status.downloadingPercent", { percent: state.percent })
            : state.kind === "restarting"
              ? t("update.status.restarting")
              : state.kind === "failed"
                ? t("update.status.failed", { error: state.error })
                : t("update.status.never");
  return (
    <section className="aset-sec">
      <h5>{t("update.title")}</h5>
      {!updatable ? (
        <p className="aset-note">{t("update.devBuild")}</p>
      ) : (
        <>
          <Row title={t("update.current", { version: version ?? "" })} help={status}>
            {state.kind === "ready" || (state.kind === "failed" && state.update) ? (
              <button
                type="button"
                className="btn btn--sm btn--primary"
                onClick={() => void installUpdate(state.kind === "ready" ? state.update : state.update!)}
              >
                {t("update.install")}
              </button>
            ) : (
              <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void checkForUpdate()}>
                <Icon name="retry" size={14} />
                {t("update.check")}
              </button>
            )}
          </Row>
          {state.kind === "ready" && state.update.body && <p className="aset-notes">{state.update.body}</p>}
          <Row title={t("update.auto")} help={t("update.autoHelp")}>
            <Switch on={auto} onChange={setAutoUpdate} label={t("update.auto")} />
          </Row>
          <p className="aset-note">{t("update.note")}</p>
        </>
      )}
    </section>
  );
}

/** One IM channel: log in with a QR code, or what it is doing once logged in. */
function ImChannel({ ch }: { ch: ImStatus }) {
  const { t } = useTranslation(["settings", "common"]);
  const api = useStore((s) => s.api);
  const groups = useStore((s) => s.groups);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const name = channelName(ch.id);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const login = ch.login?.active ? ch.login : null;
  const step = login?.step;
  const on = groups.filter((g) => ch.groups.includes(g.id));

  if (login) {
    return (
      <div className="aset-im">
        <div className="aset-im-head">
          <span className="aset-row-title">{name}</span>
          <span className="grow" />
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => void run(() => api!.imCancel(ch.id))}>
            {t("common:action.cancel")}
          </button>
        </div>
        <div className="aset-im-login">
          {step?.state === "qr" ? (
            // drawn by the daemon from the channel's login code (not from a page)
            <div className="aset-qr" dangerouslySetInnerHTML={{ __html: step.svg }} />
          ) : (
            <div className="aset-qr aset-qr--wait" />
          )}
          <div className="aset-im-steps">
            <span className="aset-row-title">
              {step?.state === "scanned"
                ? t("im.scanned")
                : step?.state === "need_code"
                  ? t("im.codePrompt")
                  : step?.state === "qr"
                    ? t("im.scan", { channel: name })
                    : t("im.preparing")}
            </span>
            {step?.state === "need_code" && (
              <form
                className="aset-im-code"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim()) void run(() => api!.imCode(ch.id, code.trim()));
                }}
              >
                <input
                  className="input"
                  value={code}
                  inputMode="numeric"
                  aria-label={t("im.codePrompt")}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button type="submit" className="btn btn--sm" disabled={busy || !code.trim()}>
                  {t("im.submitCode")}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!ch.logged_in || ch.stale) {
    return (
      <div className="aset-im">
        <Row
          title={name}
          help={
            ch.login?.error
              ? t("im.loginFailed", { error: ch.login.error })
              : ch.stale
                ? t("im.stale")
                : t("im.loggedOut")
          }
        >
          <button
            type="button"
            className="btn btn--sm btn--primary"
            disabled={busy}
            onClick={() => void run(() => api!.imLogin(ch.id))}
          >
            {t("im.login")}
          </button>
        </Row>
      </div>
    );
  }

  const hours = hoursUntil(ch.window_ends_at);
  const status = !ch.window_open
    ? t("im.windowClosed", { channel: name })
    : ch.budget === null
      ? t("im.windowOpenFree", { hours })
      : t("im.windowOpen", { hours, sent: ch.sent, budget: ch.budget });
  return (
    <div className="aset-im">
      <Row title={name} help={status}>
        <button
          type="button"
          className="btn btn--sm"
          disabled={busy}
          onClick={() => void run(() => api!.imLogout(ch.id))}
        >
          {t("im.logout")}
        </button>
      </Row>
      {ch.held > 0 && <p className="aset-note">{t("im.held", { count: ch.held })}</p>}
      <div className="aset-im-groups">
        <span className="aset-row-help">{t("im.groups")}</span>
        {on.length ? (
          on.map((g) => (
            <span key={g.id} className={`aset-im-group ${ch.focus === g.id ? "is-focus" : ""}`}>
              #{g.id} {g.name}
              {ch.focus === g.id && <span className="aset-im-focus">{t("im.focused")}</span>}
            </span>
          ))
        ) : (
          <span className="aset-row-help">{t("im.noGroups", { channel: name })}</span>
        )}
      </div>
    </div>
  );
}

function ImSection() {
  const { t } = useTranslation("settings");
  const channels = useStore((s) => s.im);
  if (!channels.length) return null;
  return (
    <section className="aset-sec">
      <h5>{t("im.title")}</h5>
      <p className="aset-note">{t("im.help")}</p>
      {channels.map((c) => (
        <ImChannel key={c.id} ch={c} />
      ))}
    </section>
  );
}

export function Settings() {
  const { t } = useTranslation("settings");
  const api = useStore((s) => s.api);
  const prefs = usePrefs();
  const [version, setVersion] = useState<string | null>(null);
  const [daemon, setDaemon] = useState<string | null>(null);
  const [engines, setEngines] = useState<EngineStatus[] | null>(null);

  useEffect(() => {
    if (inTauri) void import("@tauri-apps/api/app").then((m) => m.getVersion().then(setVersion));
    api
      ?.health()
      .then((h) => setDaemon(h.version))
      .catch(() => setDaemon(null));
    api
      ?.engines()
      .then(setEngines)
      .catch(() => setEngines([]));
  }, [api]);

  // the language "follow the system" resolves to, named in itself
  const resolved = LOCALES.find((l) => l.code === currentLocale())?.name;

  return (
    <Dialog title={t("title")} width={560} onClose={() => actions.appSettings(false)}>
      <UpdateSection version={version} />
      <section className="aset-sec">
        <h5>{t("appearance.title")}</h5>
        <Row title={t("appearance.language")}>
          <div className="aset-select">
            <Select
              value={prefs.locale}
              onChange={(v) => setPref("locale", v as LocalePref)}
              items={[
                {
                  id: "system",
                  label: t("appearance.followSystem"),
                  tag: prefs.locale === "system" ? resolved : undefined,
                },
                // each language by its own name, never translated (a wrong pick can always be undone)
                ...LOCALES.map((l) => ({ id: l.code, label: l.name })),
              ]}
            />
          </div>
        </Row>
        <Row title={t("appearance.theme")}>
          <Seg<ThemePref>
            small
            value={prefs.theme}
            onChange={(v) => setPref("theme", v)}
            options={[
              { value: "dark", label: t("appearance.dark") },
              { value: "paper", label: t("appearance.light") },
              { value: "system", label: t("appearance.followSystem") },
            ]}
          />
        </Row>
        <Row title={t("appearance.motion")} help={t("appearance.motionHelp")}>
          <Seg<MotionPref>
            small
            value={prefs.motion}
            onChange={(v) => setPref("motion", v)}
            options={[
              { value: "full", label: t("appearance.full") },
              { value: "reduce", label: t("appearance.reduced") },
            ]}
          />
        </Row>
      </section>
      <ImSection />
      <section className="aset-sec">
        <h5>{t("engines.title")}</h5>
        <div className="aset-engines">
          {ENGINES.map(([id, name]) => {
            const s = engines?.find((e) => e.id === id);
            return (
              <div key={id} className="aset-engine">
                <EngineMark id={id} size={16} color />
                <span className="grow">{name}</span>
                <span className={`aset-engine-st ${s?.available ? "ok" : ""}`} title={s?.error ?? undefined}>
                  {engines === null
                    ? t("engines.checking")
                    : s?.available
                      ? t("engines.available")
                      : s?.missing
                        ? t("engines.missing")
                        : t("engines.unavailable")}
                </span>
              </div>
            );
          })}
        </div>
      </section>
      <section className="aset-sec">
        <h5>{t("about.title")}</h5>
        <div className="facts">
          <span className="k">{t("about.app")}</span>
          <span className="v">Quattro {version ?? (inTauri ? "" : t("about.browser"))}</span>
          <span className="k">{t("about.daemon")}</span>
          <span className="v">
            {daemon ? `${daemon} · ${api?.base.replace(/^https?:\/\//, "")}` : t("about.notConnected")}
          </span>
          <span className="k">{t("about.source")}</span>
          <span className="v">
            <a href={REPO} target="_blank" rel="noreferrer" onClick={openExternal}>
              {REPO.replace(/^https:\/\//, "")}
            </a>
          </span>
        </div>
      </section>
    </Dialog>
  );
}

const REPO = "https://github.com/ShunL12324/quattro";

function openExternal(e: React.MouseEvent<HTMLAnchorElement>) {
  if (!inTauri) return;
  e.preventDefault();
  const href = e.currentTarget.href;
  void import("@tauri-apps/plugin-opener").then((m) => m.openUrl(href));
}
