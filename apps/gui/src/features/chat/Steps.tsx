// A turn's summary under the message it posted (design/js/pages/main.js steps()): 进行中 while it runs,
// its figures and changed files; its latest steps unfold below.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Run } from "../../lib/api";
import { ActionLine, RunMetrics } from "../runs/RunParts";
import { useNow } from "./runs";

export function Steps({ run }: { run: Run }) {
  const { t } = useTranslation("chat");
  const live = run.status === "running";
  const now = useNow(live);
  const recent = run.recent ?? [];
  const head = (
    <>
      {live ? (
        <span className="rhythm">
          <Icon name="steps" size={16} />
          {t("run.live")}
        </span>
      ) : (
        <Icon name="steps" size={16} />
      )}
      <RunMetrics run={run} now={now} />
      {run.files.length > 0 && (
        <span className="steps-files" title={run.files.join("\n")}>
          {t("run.files", { count: run.files.length })}
        </span>
      )}
    </>
  );
  if (!recent.length)
    return (
      <div className="steps">
        <div className="steps-head">{head}</div>
      </div>
    );
  return (
    <details className="steps">
      <summary className="steps-head" title={t("run.recent")}>
        {head}
        <Icon name="chevron-right" size={14} />
      </summary>
      <div className="steps-list">
        {recent.map((a, i) => (
          <ActionLine key={i} action={a} />
        ))}
      </div>
    </details>
  );
}
