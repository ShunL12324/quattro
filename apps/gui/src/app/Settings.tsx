// App settings (Ctrl/⌘ ,, the rail's 设置, the palette), drawn after 「银雕」's two-column
// settings dialog (design/css/settings.css): section navigation on the left, active section on the
// right (appearance & language, notifications, message channels, paired computers, engines, updates,
// about). Group settings stay in the group's side panel.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { EngineMark, Icon, LogoMark } from "../design";
import { MarkdownBody } from "../features/chat/Markdown";
import { LaunchEditor } from "../features/engines/LaunchEditor";
import { UsageScript } from "../features/engines/UsageScript";
import { reloadEngines } from "../features/members/models";
import { QuotaBars } from "../features/quota/Quota";
import { StatsSection } from "../features/stats/StatsSection";
import { currentLocale, type LocalePref, LOCALES } from "../i18n";
import {
  daemonErrorText,
  type Engine,
  ENGINES,
  type EngineStatus,
  errorText,
  type ImStatus,
  inTauri,
} from "../lib/api";
import { fullTime } from "../lib/format";
import { channelName, hoursUntil } from "../lib/im";
import {
  CHAT_SIZE_MAX,
  CHAT_SIZE_MIN,
  clampFontSize,
  DEFAULT_CHAT_SIZE,
  DEFAULT_UI_SIZE,
  type NotifyPref,
  setPref,
  type ThemePref,
  UI_SIZE_MAX,
  UI_SIZE_MIN,
  usePrefs,
} from "../lib/prefs";
import { actions, type SettingsSection, useStore } from "../lib/store";
import { checkForUpdate, installUpdate, setAutoUpdate, updatable, useAutoUpdate, useUpdate } from "../lib/updater";
import { DialogLayer } from "../ui/Dialog";
import { Help, Toggle } from "../ui/Form";
import { PaneState } from "../ui/PaneState";
import { Select } from "../ui/Select";
import { tip } from "../ui/tooltip";
import { Unfold } from "../ui/Unfold";
import { RemoteView } from "./Remote";
import { Row } from "./SettingsRow";

const SECTIONS: { id: SettingsSection; icon: string }[] = [
  { id: "appearance", icon: "theme" },
  { id: "notifications", icon: "bell" },
  { id: "channels", icon: "chat" },
  { id: "remote", icon: "remote" },
  { id: "engines", icon: "terminal" },
  { id: "statistics", icon: "activity" },
  { id: "updates", icon: "update" },
  { id: "about", icon: "info" },
];

const REPO = "https://github.com/ShunL12324/quattro";
const EMPTY_NAMES = new Set<string>();

/** Visual theme preview cards using real [data-theme="dark"] / [data-theme="light"] tokens. */
function ThemeCards({ value, onChange }: { value: ThemePref; onChange: (v: ThemePref) => void }) {
  const { t } = useTranslation("settings");
  const options: { value: ThemePref; label: string; demos: ("dark" | "light")[] }[] = [
    { value: "dark", label: t("appearance.dark"), demos: ["dark"] },
    { value: "paper", label: t("appearance.light"), demos: ["light"] },
    { value: "system", label: t("appearance.followSystem"), demos: ["light", "dark"] },
  ];
  return (
    <div className="appearance" role="group" aria-label={t("appearance.theme")}>
      {options.map((opt) => (
        <button key={opt.value} type="button" aria-pressed={value === opt.value} onClick={() => onChange(opt.value)}>
          <span className="theme-sample" aria-hidden="true">
            {opt.demos.map((mode) => (
              <span key={mode} className="theme-demo" data-theme={mode}>
                <i />
                <i />
                <i />
                <b />
              </span>
            ))}
          </span>
          <span className="theme-card-label">
            <span>{opt.label}</span>
            <Icon name="check" size={15} />
          </span>
        </button>
      ))}
    </div>
  );
}

/** Pixel stepper + numeric input (UI font size / chat message font size, applied live). */
function PxStepper({
  label,
  value,
  min,
  max,
  defaultValue,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  onChange: (next: number) => void;
}) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(value);

  const commit = (raw: string) => {
    setDraft(null);
    if (!raw.trim()) return;
    onChange(clampFontSize(raw, min, max, value));
  };

  const step = (delta: number) => {
    setDraft(null);
    onChange(clampFontSize(value + delta, min, max, value));
  };

  return (
    <div className="px-control">
      {value !== defaultValue && (
        <button
          type="button"
          className="ib mini px-reset"
          aria-label={t("appearance.resetSize", { label, px: defaultValue })}
          {...tip(t("appearance.resetSize", { label, px: defaultValue }))}
          onClick={() => {
            setDraft(null);
            onChange(defaultValue);
          }}
        >
          <Icon name="retry" size={14} />
        </button>
      )}
      <div className="px-stepper">
        <button
          type="button"
          className="px-step"
          disabled={value <= min}
          aria-label={t("appearance.decreaseSize", { label })}
          onClick={() => step(-1)}
        >
          <Icon name="minus" size={14} />
        </button>
        <label className="px-field">
          <input
            type="number"
            className="px-value"
            min={min}
            max={max}
            step={1}
            inputMode="numeric"
            aria-label={label}
            value={shown}
            onChange={(e) => {
              const next = e.target.value;
              setDraft(next);
              const parsed = Number(next);
              if (/^\d+$/.test(next) && parsed >= min && parsed <= max) onChange(parsed);
            }}
            onBlur={(e) => commit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit(e.currentTarget.value);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDraft(null);
              }
            }}
          />
          <span className="px-unit" aria-hidden="true">
            {t("appearance.pxUnit")}
          </span>
        </label>
        <button
          type="button"
          className="px-step"
          disabled={value >= max}
          aria-label={t("appearance.increaseSize", { label })}
          onClick={() => step(1)}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
    </div>
  );
}

/** Notification level radio cards + sound toggle (persisted in prefs, read by store.ts). */
function NotificationsSection() {
  const { t } = useTranslation("settings");
  const prefs = usePrefs();
  const muted = prefs.notify === "mute";
  const options: { value: NotifyPref; label: string; help: string }[] = [
    { value: "all", label: t("notifications.all"), help: t("notifications.allHelp") },
    { value: "mentions", label: t("notifications.mentions"), help: t("notifications.mentionsHelp") },
    { value: "mute", label: t("notifications.mute"), help: t("notifications.muteHelp") },
  ];
  return (
    <div className="stack">
      <div className="radio-list" role="radiogroup" aria-label={t("notifications.level")}>
        {options.map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={prefs.notify === opt.value}
            className="radio-option"
            onClick={() => setPref("notify", opt.value)}
          >
            <span className="radio-dot" aria-hidden="true" />
            <span className="radio-copy">
              <b>{opt.label}</b>
              <small>{opt.help}</small>
            </span>
          </button>
        ))}
      </div>
      <Row title={t("notifications.sound")} help={t("notifications.soundHelp")} disabled={muted}>
        <Toggle
          on={prefs.notifySound}
          disabled={muted}
          onChange={(on) => setPref("notifySound", on)}
          label={t("notifications.sound")}
        />
      </Row>
    </div>
  );
}

function UpdateSection({ version }: { version: string | null }) {
  const { t } = useTranslation("settings");
  const state = useUpdate();
  const auto = useAutoUpdate();
  const busy = state.kind === "checking" || state.kind === "downloading" || state.kind === "restarting";
  const current = version
    ? t("update.current", { version })
    : inTauri
      ? t("update.current", { version: "—" })
      : t("update.currentBrowser");

  if (!updatable) {
    return (
      <div className="stack">
        <Row title={current} help={t("update.devBuild")} />
      </div>
    );
  }

  const status =
    state.kind === "checking"
      ? t("update.status.checking")
      : state.kind === "latest"
        ? t("update.status.latest", { time: fullTime(new Date(state.at).toISOString()) })
        : state.kind === "downloading"
          ? state.percent === null
            ? t("update.status.downloading")
            : t("update.status.downloadingPercent", { percent: state.percent })
          : state.kind === "restarting"
            ? t("update.status.restarting")
            : state.kind === "ready" || state.kind === "failed"
              ? undefined
              : t("update.status.never");

  return (
    <div className="stack">
      {state.kind === "ready" && (
        <div className="update-note">
          <div className="update-note-head">
            <span className="update-note-icon">
              <Icon name="update" size={20} />
            </span>
            <div className="update-note-copy">
              <b>{t("update.status.ready", { version: state.update.version })}</b>
              <small>{t("update.note")}</small>
            </div>
            <button type="button" className="btn mini primary" onClick={() => void installUpdate()}>
              {t("update.install")}
            </button>
          </div>
          {state.update.body && (
            <div className="aset-notes">
              <MarkdownBody text={state.update.body} names={EMPTY_NAMES} />
            </div>
          )}
        </div>
      )}
      {state.kind === "failed" && (
        <PaneState
          text={
            state.update
              ? t("update.status.installFailedTitle", { version: state.update.version })
              : t("update.status.failedTitle")
          }
          error={state.error}
          onRetry={() => void (state.update ? installUpdate() : checkForUpdate())}
        />
      )}
      <Row title={current} help={status}>
        {state.kind === "ready" || state.kind === "failed" ? null : (
          <button type="button" className="btn mini" disabled={busy} onClick={() => void checkForUpdate()}>
            <Icon name="retry" size={14} />
            {t("update.check")}
          </button>
        )}
      </Row>
      <Row
        title={
          <span className="line">
            {t("update.auto")}
            <Help label={t("update.auto")} text={`${t("update.autoHelp")}\n${t("update.note")}`} />
          </span>
        }
      >
        <Toggle on={auto} onChange={setAutoUpdate} label={t("update.auto")} />
      </Row>
    </div>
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
      <div className="wx-panel">
        <Row title={name}>
          <button type="button" className="btn mini ghost" onClick={() => void run(() => api!.imCancel(ch.id))}>
            {t("common:action.cancel")}
          </button>
        </Row>
        <div className="aset-im-login">
          {step?.state === "qr" ? (
            // drawn by the daemon from the channel's login code (not from a page)
            <div className="aset-qr" dangerouslySetInnerHTML={{ __html: step.svg }} />
          ) : (
            <div className="aset-qr aset-qr--wait" />
          )}
          <div className="aset-im-steps">
            <span className="aset-im-step-title">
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
                <button type="submit" className="btn mini primary" disabled={busy || !code.trim()}>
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
      <div className="wx-panel">
        <Row
          title={name}
          help={
            ch.login?.error ? (
              <span className="aset-im-error">{t("im.loginFailed", { error: ch.login.error })}</span>
            ) : ch.stale ? (
              t("im.stale")
            ) : (
              t("im.loggedOut")
            )
          }
        >
          <button
            type="button"
            className="btn mini primary"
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
  const status = !ch.window_open ? (
    // closed: say so, and how to open it behind the "?"
    <span className="line">
      {t("im.windowClosedShort")}
      <Help label={t("im.windowClosedShort")} text={t("im.windowClosed", { channel: name })} />
    </span>
  ) : ch.budget === null ? (
    t("im.windowOpenFree", { hours })
  ) : (
    t("im.windowOpen", { hours, sent: ch.sent, budget: ch.budget })
  );
  return (
    <div className="wx-panel">
      <Row title={name} help={status}>
        <button
          type="button"
          className="btn mini ghost"
          disabled={busy}
          onClick={() => void run(() => api!.imLogout(ch.id))}
        >
          {t("im.logout")}
        </button>
      </Row>
      {ch.held > 0 && <span className="badge warn">{t("im.held", { count: ch.held })}</span>}
      <div className="aset-im-groups">
        <span className="aset-row-help">{t("im.groups")}</span>
        {on.length ? (
          on.map((g) => (
            <span key={g.id} className={`aset-im-group ${ch.focus === g.id ? "is-focus" : ""}`}>
              {g.name}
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

function ChannelsSection() {
  const { t } = useTranslation("settings");
  const channels = useStore((s) => s.im);
  return (
    <div className="stack">
      <p className="settings-note">{t("im.help")}</p>
      {channels.length ? (
        <div className="wx-list">
          {channels.map((c) => (
            <ImChannel key={c.id} ch={c} />
          ))}
        </div>
      ) : (
        <PaneState text={t("im.empty")} />
      )}
    </div>
  );
}

function AboutSection({
  version,
  daemon,
  base,
}: {
  version: string | null;
  daemon: string | null;
  base: string | undefined;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const openRepo = async () => {
    if (inTauri) {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(REPO);
    } else {
      window.open(REPO, "_blank", "noopener,noreferrer");
    }
  };
  const subtitle = inTauri ? (version ? `${version} · ${t("about.desktop")}` : t("about.desktop")) : t("about.browser");
  const hostAddr = base?.replace(/^https?:\/\//, "");
  const copyAddr = () => {
    if (!hostAddr) return;
    void navigator.clipboard?.writeText(hostAddr).then(() => {
      setCopiedAddr(true);
      window.setTimeout(() => setCopiedAddr(false), 1600);
    });
  };
  return (
    <div className="about-panel">
      <div className="about-hero">
        <LogoMark size={72} />
        <h3>Quattro</h3>
        <small>{subtitle}</small>
        <p>{t("about.tagline")}</p>
      </div>
      <div className="about-rows">
        <Row title={t("about.daemon")}>
          <span className="about-value">{daemon ?? t("about.notConnected")}</span>
        </Row>
        {hostAddr && (
          <Row title={t("about.address")}>
            <div className="about-addr">
              <button
                type="button"
                className="btn ghost icon sm"
                onClick={copyAddr}
                aria-label={copiedAddr ? t("about.copied") : t("common:action.copy")}
                {...tip(copiedAddr ? t("about.copied") : t("common:action.copy"))}
              >
                <Icon name={copiedAddr ? "check" : "copy"} size={14} />
              </button>
              <span className="about-value">{hostAddr}</span>
            </div>
          </Row>
        )}
        <Row title={t("about.source")}>
          <a
            className="about-link"
            href={REPO}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (!inTauri) return;
              e.preventDefault();
              void openRepo();
            }}
          >
            {REPO.replace(/^https:\/\//, "")}
          </a>
        </Row>
      </div>
    </div>
  );
}

function EnginesSection({
  engines,
  onRecheck,
  onChanged,
}: {
  engines: EngineStatus[] | null;
  onRecheck: () => void;
  /** an engine's launch command was saved: its status is new */
  onChanged: () => void;
}) {
  const { t } = useTranslation("settings");
  const checking = engines === null;
  const api = useStore((s) => s.api);
  const quota = useStore((s) => s.quota);
  // the engine whose launch command is open for editing (one at a time)
  const [launch, setLaunch] = useState<Engine | null>(null);
  // … or its usage script
  const [script, setScript] = useState<Engine | null>(null);
  const settings = useStore((s) => s.usageSettings);
  // the allowances as of now: the engines are asked when the section opens (their answers arrive as
  // quota events too)
  useEffect(() => {
    void api?.quota(true).catch(() => undefined);
    void actions.loadUsageSettings();
  }, [api]);
  return (
    <div className="engine-check" aria-live="polite">
      {settings?.error && (
        <div className="launch-error" role="alert">
          <Icon name="warning" size={14} />
          <span>{t("usage.fileWrong", { error: daemonErrorText(settings.error) })}</span>
        </div>
      )}
      <div className="engine-list">
        {ENGINES.map(([id, name]) => {
          const s = engines?.find((e) => e.id === id);
          const errText = !checking && s && !s.available && s.error ? s.error : null;
          return (
            <div key={id} className="engine-item">
              <div className="engine-head">
                <EngineMark id={id} size={18} color />
                <span className="engine-name">{name}</span>
                {checking ? (
                  <span className="engine-status">
                    <Icon name="loading" size={14} />
                    {t("engines.checking")}
                  </span>
                ) : s?.available ? (
                  <span className="badge good">{t("engines.available")}</span>
                ) : s?.missing ? (
                  <span className="badge">{t("engines.missing")}</span>
                ) : (
                  <span className="badge bad">{t("engines.unavailable")}</span>
                )}
                <div className="engine-controls">
                  <button
                    type="button"
                    className="btn mini ghost engine-launch-toggle"
                    aria-expanded={launch === id}
                    onClick={() => {
                      setLaunch((cur) => (cur === id ? null : id));
                      setScript(null);
                    }}
                  >
                    <Icon name="terminal" size={14} />
                    {t("launch.edit")}
                  </button>
                  {settings && (
                    <button
                      type="button"
                      className="btn mini ghost engine-launch-toggle"
                      aria-expanded={script === id}
                      onClick={() => {
                        setScript((cur) => (cur === id ? null : id));
                        setLaunch(null);
                      }}
                    >
                      <Icon name="activity" size={14} />
                      {t("usage.edit")}
                    </button>
                  )}
                </div>
              </div>
              {errText && <p className={s?.missing ? "engine-note" : "engine-error"}>{errText}</p>}
              <QuotaBars snapshot={quota[id]} />
              <Unfold open={script === id}>
                <UsageScript engine={id} />
              </Unfold>
              <Unfold open={launch === id}>
                <LaunchEditor engine={id} onSaved={onChanged} />
              </Unfold>
            </div>
          );
        })}
      </div>
      <div className="engine-actions">
        <button type="button" className="btn mini" disabled={checking} onClick={onRecheck}>
          <Icon name="retry" size={14} />
          {t("engines.recheck")}
        </button>
      </div>
    </div>
  );
}

export function Settings() {
  const { t } = useTranslation(["settings", "common"]);
  const api = useStore((s) => s.api);
  const prefs = usePrefs();
  const section = useStore((s) => s.appSettings) ?? "appearance";
  const [version, setVersion] = useState<string | null>(null);
  const [daemon, setDaemon] = useState<string | null>(null);
  const [engines, setEngines] = useState<EngineStatus[] | null>(null);

  // 重新检查: the daemon asks every engine again
  const checkEngines = useCallback(() => {
    setEngines(null);
    api
      ?.engines(null, true)
      .then(setEngines)
      .catch(() => setEngines([]));
  }, [api]);
  // a launch command was saved (the daemon already asked that engine again): the new status, here
  // and in the pickers
  const enginesChanged = useCallback(() => {
    if (!api) return;
    api
      .engines()
      .then(setEngines)
      .catch(() => undefined);
    void reloadEngines(api);
  }, [api]);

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
  const close = () => actions.appSettings(false);

  return (
    <DialogLayer title={t("title")} onClose={close}>
      <div className="sheet-dialog settings-modal" data-dialog="settings" tabIndex={-1}>
        <div className="settings-dialog">
          <aside className="settings-nav" aria-label={t("sections.nav")}>
            <h1>{t("title")}</h1>
            {/* one Tab stop: the arrows move between sections, as in a tab list */}
            <div
              className="settings-tabs"
              role="tablist"
              aria-orientation="vertical"
              onKeyDown={(e) => {
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
                const from = SECTIONS.findIndex((s) => s.id === section);
                const i =
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? SECTIONS.length - 1
                      : (from + (e.key === "ArrowDown" ? 1 : -1) + SECTIONS.length) % SECTIONS.length;
                e.preventDefault();
                e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[i]?.focus();
                actions.appSettings(SECTIONS[i].id);
              }}
            >
              {SECTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={section === s.id}
                  tabIndex={section === s.id ? 0 : -1}
                  onClick={() => actions.appSettings(s.id)}
                >
                  <Icon name={s.icon} size={17} />
                  <span>{t(`sections.${s.id}`)}</span>
                </button>
              ))}
            </div>
          </aside>
          <section className="settings-body" role="tabpanel" aria-label={t(`sections.${section}`)}>
            <div className="settings-head">
              <h2>{t(`sections.${section}`)}</h2>
              <button
                type="button"
                className="ib settings-close"
                aria-label={t("common:action.close")}
                {...tip(t("common:action.close"))}
                onClick={close}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
            <div key={section} className="settings-content">
              {section === "appearance" && (
                <div className="stack">
                  <ThemeCards value={prefs.theme} onChange={(v) => setPref("theme", v)} />
                  <Row title={t("appearance.language")}>
                    <Select
                      label={t("appearance.language")}
                      value={prefs.locale}
                      onChange={(v) => setPref("locale", v as LocalePref)}
                      items={[
                        { id: "system", label: t("appearance.followSystem"), tag: resolved },
                        // each language by its own name, never translated (a wrong pick can always be undone)
                        ...LOCALES.map((l) => ({ id: l.code, label: l.name })),
                      ]}
                    />
                  </Row>
                  <Row
                    title={t("appearance.uiSize")}
                    help={t("appearance.uiSizeHelp", { min: UI_SIZE_MIN, max: UI_SIZE_MAX, def: DEFAULT_UI_SIZE })}
                  >
                    <PxStepper
                      label={t("appearance.uiSize")}
                      value={prefs.uiSize}
                      min={UI_SIZE_MIN}
                      max={UI_SIZE_MAX}
                      defaultValue={DEFAULT_UI_SIZE}
                      onChange={(v) => setPref("uiSize", v)}
                    />
                  </Row>
                  <Row
                    title={t("appearance.chatSize")}
                    help={t("appearance.chatSizeHelp", {
                      min: CHAT_SIZE_MIN,
                      max: CHAT_SIZE_MAX,
                      def: DEFAULT_CHAT_SIZE,
                    })}
                  >
                    <PxStepper
                      label={t("appearance.chatSize")}
                      value={prefs.chatSize}
                      min={CHAT_SIZE_MIN}
                      max={CHAT_SIZE_MAX}
                      defaultValue={DEFAULT_CHAT_SIZE}
                      onChange={(v) => setPref("chatSize", v)}
                    />
                  </Row>
                  <Row title={t("appearance.reduceMotion")} help={t("appearance.motionHelp")}>
                    <Toggle
                      on={prefs.motion === "reduce"}
                      onChange={(on) => setPref("motion", on ? "reduce" : "full")}
                      label={t("appearance.reduceMotion")}
                    />
                  </Row>
                </div>
              )}
              {section === "notifications" && <NotificationsSection />}
              {section === "channels" && <ChannelsSection />}
              {section === "remote" && <RemoteView />}
              {section === "updates" && <UpdateSection version={version} />}
              {section === "about" && <AboutSection version={version} daemon={daemon} base={api?.base} />}
              {section === "engines" && (
                <EnginesSection engines={engines} onRecheck={checkEngines} onChanged={enginesChanged} />
              )}
              {section === "statistics" && <StatsSection />}
            </div>
          </section>
        </div>
      </div>
    </DialogLayer>
  );
}
