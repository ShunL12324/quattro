// A turn's summary under the message it posted (design/js/pages/main.js steps()): 进行中 while it runs
// and how many steps; its figures, the files it changed and its latest steps unfold below.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Run } from "../../lib/api";
import { fileName } from "../../lib/format";
import { ActionLine, Roll, RunMetrics } from "../runs/RunParts";
import { useNow } from "./runs";

export function Steps({ run }: { run: Run }) {
  const { t } = useTranslation("chat");
  const live = run.status === "running";
  const now = useNow(live);
  const recent = run.recent ?? [];
  return (
    <details className="steps">
      <summary className="steps-head" title={t("run.recent")}>
        {live ? (
          <span className="rhythm">
            <Icon name="steps" size={16} />
            {t("run.live")}
          </span>
        ) : (
          <Icon name="steps" size={16} />
        )}
        <span>
          <Roll as="span" value={run.steps} /> {t("run.stepUnit", { count: run.steps })}
        </span>
        <Icon name="chevron-right" size={14} />
      </summary>
      <div className="steps-list">
        <div className="line wrap">
          <RunMetrics run={run} now={now} />
          {run.files.length > 0 && <span className="steps-files">{t("run.files", { count: run.files.length })}</span>}
        </div>
        {run.files.length > 0 && <small className="step-files">{run.files.map(fileName).join(" · ")}</small>}
        {recent.map((a, i) => (
          <ActionLine key={i} action={a} />
        ))}
      </div>
    </details>
  );
}
