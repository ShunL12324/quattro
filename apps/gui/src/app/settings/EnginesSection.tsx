import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { EngineMark, Icon } from "../../design";
import { EngineControls, type EngineEditor } from "../../features/engines/EngineControls";
import { LaunchEditor } from "../../features/engines/LaunchEditor";
import { UsageScript } from "../../features/engines/UsageScript";
import { QuotaBars } from "../../features/quota/Quota";
import { daemonErrorText, type Engine, ENGINES, type EngineStatus } from "../../lib/api";
import { engineErrorText } from "../../lib/engineError";
import { actions, useStore } from "../../lib/store";
import { Unfold } from "../../ui/Unfold";

export function EnginesSection({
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
  // the engine whose launch command or usage script is open for editing (one at a time)
  const [editor, setEditor] = useState<{ engine: Engine; what: EngineEditor } | null>(null);
  // the last answer stays while the engines are asked again, so that no button jumps
  const [known, setKnown] = useState(engines);
  if (engines && engines !== known) setKnown(engines);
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
          <Icon name="warning" size="inline" />
          <span>{t("usage.fileWrong", { error: daemonErrorText(settings.error) })}</span>
        </div>
      )}
      <div className="engine-list">
        {ENGINES.map(([id, name]) => {
          const s = engines?.find((e) => e.id === id);
          const errText = !checking && s && !s.available && s.error ? engineErrorText(s.error) : null;
          return (
            <div key={id} className="engine-item">
              <div className="engine-head">
                <EngineMark id={id} color />
                <span className="engine-name">{name}</span>
                {checking ? (
                  <span className="engine-status">
                    <Icon name="loading" size="inline" />
                    {t("engines.checking")}
                  </span>
                ) : s?.available ? (
                  <span className="badge good">{t("engines.available")}</span>
                ) : s?.missing ? (
                  <span className="badge">{t("engines.missing")}</span>
                ) : (
                  <span className="badge bad">{t("engines.unavailable")}</span>
                )}
                <EngineControls
                  name={name}
                  broken={known?.find((e) => e.id === id)?.available === false}
                  usage={!!settings}
                  open={editor?.engine === id ? editor.what : null}
                  onOpen={(what) => setEditor(what && { engine: id, what })}
                />
              </div>
              {errText && <p className={s?.missing ? "engine-note" : "engine-error"}>{errText}</p>}
              <QuotaBars snapshot={quota[id]} />
              <Unfold open={editor?.engine === id && editor.what === "usage"}>
                <UsageScript engine={id} />
              </Unfold>
              <Unfold open={editor?.engine === id && editor.what === "launch"}>
                <LaunchEditor engine={id} onSaved={onChanged} />
              </Unfold>
            </div>
          );
        })}
      </div>
      <div className="engine-actions">
        <button type="button" className="btn mini" disabled={checking} onClick={onRecheck}>
          <Icon name="retry" size="inline" />
          {t("engines.recheck")}
        </button>
      </div>
    </div>
  );
}
