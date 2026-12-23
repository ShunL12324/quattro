// What the boss sets on this computer: the light, notifications, and which engines can be used.
import {
  Choice,
  Page,
  Ready,
  SettingGroup,
  SettingRow,
  Settings as SettingsColumn,
  setTheme,
  Switch,
} from "@quattro/kit";

import { useEngines, useText } from "../hooks.tsx";
import { type Prefs, setPrefs, usePrefs } from "../prefs.ts";
import { ENGINE_NAMES, engineInfo, ENGINES } from "./members.ts";

export function Settings() {
  const t = useText();
  const prefs = usePrefs();
  const engines = useEngines();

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
          <SettingRow label={t.settings.notify} note={t.settings.notifyNote}>
            <Switch label={t.settings.notify} checked={prefs.notify} onChange={(notify) => setPrefs({ notify })} />
          </SettingRow>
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
      </SettingsColumn>
    </Page>
  );
}
