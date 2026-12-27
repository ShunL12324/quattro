// One run's log as readable steps (commands + output, files, messages, errors), with the raw log a click away.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { readableRun, type RunStep } from "../../lib/runlog";
import { PaneState } from "../../ui/PaneState";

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

/** Inline `code` spans inside a member's note so backticks read as code, not punctuation. */
function inlineCode(s: string) {
  const parts = s.split(/(`[^`\n]+`)/g);
  if (parts.length === 1) return s;
  return parts.map((part, i) =>
    i % 2 === 1 && part.length > 2 ? (
      // eslint-disable-next-line @eslint-react/no-array-index-key -- fixed regex split of one message string; repeated code spans are valid
      <code key={i}>{part.slice(1, -1)}</code>
    ) : (
      part
    ),
  );
}

export function RunLog({
  text,
  offset = 0,
  error,
  onRetry,
  earlier,
}: {
  /** `null` while the log is still being read. */
  text: string | null;
  /** UTF-8 byte offset of `text` in the run log file so step keys survive prepending earlier pages. */
  offset?: number;
  /** Why reading the log failed. */
  error?: unknown;
  /** Reads the log again after a failure. */
  onRetry?: () => void;
  /** The log goes on before `text`: loads more of it. */
  earlier?: { load: () => void; busy: boolean };
}) {
  const { t, i18n } = useTranslation("members");
  // step titles are built in the app's language: parsed again when it changes
  const steps = useMemo(() => readableRun(text ?? "", offset), [text, offset, i18n.language]); // eslint-disable-line react-hooks/exhaustive-deps -- readableRun formats step titles in the active locale
  const [raw, setRaw] = useState(false);
  if (error !== undefined && error !== null) {
    return (
      <div className="runlog">
        <PaneState text={t("runLog.failed")} error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (text === null) {
    return (
      <div className="runlog">
        <PaneState loading text={t("runLog.loading")} />
      </div>
    );
  }
  if (!text) {
    return (
      <div className="runlog">
        <PaneState text={t("runLog.empty")} />
      </div>
    );
  }
  const stepCount = steps.filter((s) => TOOL_STEPS.has(s.kind)).length;
  return (
    <div className="runlog">
      <div className="runlog-bar">
        <span className="fill">{t(earlier ? "runLog.lastSteps" : "runLog.steps", { count: stepCount })}</span>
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
          {steps.map((s) => (
            <li key={s.key} className={`runlog-step runlog-step--${s.kind} ${s.failed ? "is-failed" : ""}`}>
              <Icon name={ICON[s.kind]} size={14} />
              <div className="runlog-body">
                <div className={`runlog-title ${s.kind === "cmd" ? "mono" : ""}`}>
                  {s.kind === "text" ? inlineCode(s.title) : s.title}
                </div>
                {s.detail && (
                  <details open={s.failed || undefined}>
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
