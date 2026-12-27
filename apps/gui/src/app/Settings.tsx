// App settings (Ctrl/⌘ ,, the rail's 设置, the palette), drawn after 「银雕」's two-column
// settings dialog (design/css/settings.css): section navigation on the left, active section on the
// right (appearance & language, notifications, message channels, paired computers, engines, updates,
// about). Group settings stay in the group's side panel.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { reloadEngines } from "../features/members/models";
import { StatsSection } from "../features/stats/StatsSection";
import { type EngineStatus, inTauri } from "../lib/api";
import { actions, type SettingsSection, useStore } from "../lib/store";
import { DialogLayer } from "../ui/Dialog";
import { tip } from "../ui/tooltip";
import { RemoteView } from "./Remote";
import { AboutSection } from "./settings/AboutSection";
import { AppearanceSection } from "./settings/AppearanceSection";
import { ChannelsSection } from "./settings/ChannelsSection";
import { EnginesSection } from "./settings/EnginesSection";
import { NotificationsSection } from "./settings/NotificationsSection";
import { UpdateSection } from "./settings/UpdateSection";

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

export function Settings() {
  const { t } = useTranslation(["settings", "common"]);
  const api = useStore((s) => s.api);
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
              {section === "appearance" && <AppearanceSection />}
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
