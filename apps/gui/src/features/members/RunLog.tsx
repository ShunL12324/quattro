// One run's log as readable steps (commands + output, files, messages, errors), with the raw log a click away.
import { useMemo, useState } from "react";

import { Icon } from "../../design";
import { readableRun, type RunStep } from "../../lib/runlog";

const ICON: Record<RunStep["kind"], string> = {
  cmd: "terminal",
  edit: "edit",
  read: "file",
  say: "chat",
  text: "messaging",
  error: "warning",
  done: "check",
  raw: "system",
  input: "reply",
};

export function RunLog({ text }: { text: string }) {
  const steps = useMemo(() => readableRun(text), [text]);
  const [raw, setRaw] = useState(false);
  if (!text) return <div className="runlog runlog--empty">暂无日志</div>;
  return (
    <div className="runlog">
      <div className="runlog-bar">
        <span className="grow t3">{steps.length} 步</span>
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => setRaw((v) => !v)}>
          {raw ? "看步骤" : "原始日志"}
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
                    <summary>{s.failed ? "输出（失败）" : "输出"}</summary>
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
