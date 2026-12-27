import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { currentLocale, type LocalePref, LOCALES } from "../../i18n";
import {
  CHAT_SIZE_MAX,
  CHAT_SIZE_MIN,
  clampFontSize,
  DEFAULT_CHAT_SIZE,
  DEFAULT_UI_SIZE,
  setPref,
  type ThemePref,
  UI_SIZE_MAX,
  UI_SIZE_MIN,
  usePrefs,
} from "../../lib/prefs";
import { Toggle } from "../../ui/Form";
import { Select } from "../../ui/Select";
import { tip } from "../../ui/tooltip";
import { Row } from "../SettingsRow";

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

export function AppearanceSection() {
  const { t } = useTranslation("settings");
  const prefs = usePrefs();
  // the language "follow the system" resolves to, named in itself
  const resolved = LOCALES.find((l) => l.code === currentLocale())?.name;

  return (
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
  );
}
