// An engine's usage from the user's own script (#1077), in Settings → 引擎: which file it is, a try,
// and how to write one. The settings file is the one place it is kept (~/.quattro/settings.json):
// people and members edit it by hand, and choosing a file here writes the same line.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { ApiError, type Engine, engineFacts, errorText, inTauri } from "../../lib/api";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { MarkdownBody } from "../chat/Markdown";

const NOBODY = new Set<string>();

async function invoke(command: string, args?: Record<string, unknown>) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke(command, args).catch((e) => {
    throw ApiError.from(String(e));
  });
}

export function UsageScript({ engine }: { engine: Engine }) {
  const { t } = useTranslation("settings");
  const api = useStore((s) => s.api);
  const settings = useStore((s) => s.usageSettings);
  const script = settings?.scripts[engine];
  const facts = engineFacts(engine);
  const [busy, setBusy] = useState(false);
  // the last try went well: how many limits it gave (what went wrong shows with the usage itself)
  const [works, setWorks] = useState<number | null>(null);
  const [err, setErr] = useState<unknown>(null);

  // the file is written, then read by the daemon at once
  const change = async (path: string | null) => {
    setErr(null);
    setWorks(null);
    try {
      await invoke("set_usage_script", { engine, script: path });
      await actions.loadUsageSettings();
      if (path) await tryIt();
    } catch (e) {
      setErr(e);
    }
  };
  const choose = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const path = await open({ defaultPath: settings?.path });
    if (typeof path === "string") await change(path);
  };
  const tryIt = async () => {
    if (!api) return;
    setBusy(true);
    setErr(null);
    setWorks(null);
    try {
      const q = await api.checkUsage(engine);
      if (!q.error) setWorks(q.windows.length);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  if (!settings) return null;
  return (
    <div className="launch">
      <div className="launch-field">
        <span>{t("usage.script")}</span>
        <div className="usage-script">
          {script ? (
            <code className="clip" {...tip(script.script.join(" "))}>
              {script.script.join(" ")}
            </code>
          ) : (
            <span className="launch-hint">
              {facts.reportsUsage ? t("usage.builtIn") : t("usage.none", { engine: facts.name })}
            </span>
          )}
          {inTauri && (
            <button type="button" className="btn mini" onClick={() => void choose()}>
              {t("usage.choose")}
            </button>
          )}
          {inTauri && script && (
            <button type="button" className="btn mini ghost" onClick={() => void change(null)}>
              {t("usage.remove")}
            </button>
          )}
        </div>
      </div>
      {err != null && (
        <div className="launch-error" role="alert">
          <Icon name="warning" size="inline" />
          <span>{errorText(err)}</span>
        </div>
      )}
      {works != null && (
        <div className="launch-ok" role="status">
          <Icon name="check" size="inline" />
          {t("usage.works", { count: works })}
        </div>
      )}
      <Guide initial={settings.guide} />
      <div className="launch-bar">
        <small className="launch-hint">{script ? t("usage.every", { n: script.every }) : t("usage.hint")}</small>
        {inTauri && (
          <button
            type="button"
            className="btn mini ghost"
            onClick={() => void invoke("open_settings_file").catch((e) => setErr(e))}
          >
            {t("usage.openFile")}
          </button>
        )}
        <button type="button" className="btn mini primary" disabled={busy || !script} onClick={() => void tryIt()}>
          {busy && <Icon name="loading" size="inline" />}
          {busy ? t("usage.trying") : t("usage.try")}
        </button>
      </div>
    </div>
  );
}

/** How to write one: the text members read with `quattro guide usage`. */
function Guide({ initial }: { initial?: string }) {
  const { t } = useTranslation("settings");
  const api = useStore((s) => s.api);
  const [fetched, setFetched] = useState("");
  const text = initial || fetched;
  useEffect(() => {
    if (initial) return;
    let live = true;
    api?.usageSettings().then(
      (s) => live && setFetched(s.guide ?? ""),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, initial]);
  if (!text) return null;
  return (
    <details className="launch-searched usage-guide">
      <summary>{t("usage.guide")}</summary>
      <div className="text">
        <MarkdownBody text={text} names={NOBODY} />
      </div>
    </details>
  );
}
