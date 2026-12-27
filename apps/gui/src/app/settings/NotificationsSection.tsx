import { useTranslation } from "react-i18next";

import { type NotifyPref, setPref, usePrefs } from "../../lib/prefs";
import { Toggle } from "../../ui/Form";
import { Row } from "../SettingsRow";

/** Notification level radio cards + sound toggle (persisted in prefs, read by store.ts). */
export function NotificationsSection() {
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
