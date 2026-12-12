// One run's log as readable steps (commands + output, files, messages, errors), with the raw log a click away.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { readableRun, type RunStep } from "../../lib/runlog";

const ICON: Record<RunStep["kind"], string> = {
  cmd: "terminal",
  edit: "edit",
  read: "file",
  say: "send",
  text: "chat",
  error: "warning",
  done: "check",
  raw: "more",
  input: "reply",
};

/** What counts as a step, as the run's own count does (Run.steps): each tool call, not the member's
 *  text, its prompt or the log's other lines. */
const TOOL_STEPS = new Set<RunStep["kind"]>(["cmd", "edit", "read", "say"]);

export function RunLog({
  text,
  earlier,
}: {
  text: string;
  /** The log goes on before `text`: loads more of it. */
  earlier?: { load: () => void; busy: boolean };
}) {
  const { t, i18n } = useTranslation("members");
  // step titles are built in the app's language: parsed again when it changes
  const steps = useMemo(() => readableRun(text), [text, i18n.language]); // eslint-disable-line react-hooks/exhaustive-deps
  const [raw, setRaw] = useState(false);
  if (!text) return <div className="runlog runlog--empty">{t("runLog.empty")}</div>;
  return (
    <div className="runlog">
      <div className="runlog-bar">
        <span className="grow">{t("runLog.steps", { count: steps.filter((s) => TOOL_STEPS.has(s.kind)).length })}</span>
        {earlier && (
          <button type="button" className="btn mini ghost" disabled={earlier.busy} onClick={earlier.load}>
            <Icon name="clock" size={14} />
            {t("runLog.earlier", { count: 400 })}
          </button>
        )}
        <button type="button" className="btn mini ghost" onClick={() => setRaw((v) => !v)}>
          <Icon name={raw ? "steps" : "terminal"} size={14} />
          {raw ? t("runLog.showSteps") : t("runLog.showRaw")}
        </button>
      </div>
      {raw || !steps.length ? (
        <pre className="log">{text}</pre>
      ) : (
        <ol className="runlog-steps">
          {steps.map((s, i) => (
            <li key={i} className={`runlog-step runlog-step--${s.kind} ${s.failed ? "is-failed" : ""}`}>
              <Icon name={ICON[s.kind]} size={14} />
              <div className="runlog-body">
                <div className={`runlog-title ${s.kind === "cmd" ? "mono" : ""}`}>{s.title}</div>
                {s.detail && (
                  <details>
                    <summary>{s.failed ? t("runLog.outputFailed") : t("runLog.output")}</summary>
                    <pre className="log">{s.detail}</pre>
                  </details>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
