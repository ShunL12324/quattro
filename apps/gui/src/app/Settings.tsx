// App settings (Ctrl/⌘ ,, the rail's 设置, the palette), drawn after 「银雕」's two-column
// settings dialog (design/css/settings.css): section navigation on the left, active section on the
// right (appearance & language, notifications, message channels, paired computers, engines, updates,
// about). Group settings stay in the group's side panel.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { reloadEngines } from "../features/members/models";
import { StatsSection } from "../features/stats/StatsSection";
import { type EngineStatus, inTauri } from "../lib/api";
import { SETTINGS_SECTIONS, type SettingsSection } from "../lib/model/navigation";
import { actions, useStore } from "../lib/store";
import { DialogLayer } from "../ui/Dialog";
import { useScrollEdges } from "../ui/scrollEdges";
import { tip } from "../ui/tooltip";
import { RemoteView } from "./Remote";
import { AboutSection } from "./settings/AboutSection";
import { AppearanceSection } from "./settings/AppearanceSection";
import { ChannelsSection } from "./settings/ChannelsSection";
import { EnginesSection } from "./settings/EnginesSection";
import { NotificationsSection } from "./settings/NotificationsSection";
import { UpdateSection } from "./settings/UpdateSection";

interface SettingsSectionContext {
  version: string | null;
  daemon: string | null;
  base: string | undefined;
  engines: EngineStatus[] | null;
  onRecheckEngines: () => void;
  onEnginesChanged: () => void;
}

const SECTION_VIEWS: Record<SettingsSection, { icon: string; render: (ctx: SettingsSectionContext) => ReactNode }> = {
  appearance: { icon: "theme", render: () => <AppearanceSection /> },
  notifications: { icon: "bell", render: () => <NotificationsSection /> },
  channels: { icon: "chat", render: () => <ChannelsSection /> },
  remote: { icon: "remote", render: () => <RemoteView /> },
  engines: {
    icon: "terminal",
    render: ({ engines, onRecheckEngines, onEnginesChanged }) => (
      <EnginesSection engines={engines} onRecheck={onRecheckEngines} onChanged={onEnginesChanged} />
    ),
  },
  statistics: { icon: "activity", render: () => <StatsSection /> },
  updates: { icon: "update", render: ({ version }) => <UpdateSection version={version} /> },
  about: {
    icon: "info",
    render: ({ version, daemon, base }) => <AboutSection version={version} daemon={daemon} base={base} />,
  },
};

function SettingsScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useScrollEdges(ref);
  return (
    <div ref={ref} className="settings-content">
      {children}
    </div>
  );
}

export function Settings() {
  const { t } = useTranslation(["settings", "common"]);
  const api = useStore((s) => s.api);
  const section = useStore((s) => s.appSettings) ?? SETTINGS_SECTIONS[0];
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

  const close = () => actions.appSettings(false);

  return (
    <DialogLayer title={t("title")} onClose={close}>
      <div className="sheet-dialog settings-modal" data-dialog="settings" tabIndex={-1}>
        <div className="settings-dialog">
          <aside className="settings-nav" aria-label={t("sections.nav")}>
            <h1>{t("title")}</h1>
            {/* one Tab stop: the arrows move between sections, as in a tab list */}
            {/* eslint-disable-next-line jsx-a11y-x/interactive-supports-focus -- WAI-ARIA tablist delegates focus to its child role="tab" buttons via roving tabindex */}
            <div
              className="settings-tabs"
              role="tablist"
              aria-orientation="vertical"
              onKeyDown={(e) => {
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
                const from = SETTINGS_SECTIONS.indexOf(section);
                const i =
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? SETTINGS_SECTIONS.length - 1
                      : (from + (e.key === "ArrowDown" ? 1 : -1) + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length;
                e.preventDefault();
                e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[i]?.focus();
                actions.appSettings(SETTINGS_SECTIONS[i]);
              }}
            >
              {SETTINGS_SECTIONS.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  data-section={id}
                  aria-selected={section === id}
                  tabIndex={section === id ? 0 : -1}
                  onClick={() => actions.appSettings(id)}
                >
                  <Icon name={SECTION_VIEWS[id].icon} size="control" />
                  <span>{t(`sections.${id}`)}</span>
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
                <Icon name="close" size="control" />
              </button>
            </div>
            <SettingsScroll key={section}>
              {SECTION_VIEWS[section].render({
                version,
                daemon,
                base: api?.base,
                engines,
                onRecheckEngines: checkEngines,
                onEnginesChanged: enginesChanged,
              })}
            </SettingsScroll>
          </section>
        </div>
      </div>
    </DialogLayer>
  );
}
