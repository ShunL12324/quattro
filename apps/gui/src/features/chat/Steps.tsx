// A turn's summary under the message it posted (design/js/pages/main.js steps()): 进行中 while it runs
// and how many steps; its figures, the files it changed and its latest steps unfold below.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Run } from "../../lib/api";
import { fileName } from "../../lib/format";
import { ActionLine, Roll, RunMetrics } from "../runs/RunParts";
import { useNow } from "./runs";

/** Brings an opened steps list into view as it grows (design/js/interactions.js, toggle): only the
 *  history scrolls, only as far as needed, never past the line itself, and it stops as soon as the
 *  list fits or the reader scrolls themselves. */
function reveal(steps: HTMLDetailsElement) {
  if (!steps.open) return;
  const history = steps.closest<HTMLElement>(".history");
  if (!history) return;
  const composer = history.closest(".conversation")?.querySelector(".composer");
  const cancel = new AbortController();
  const stop = () => {
    watch.disconnect();
    cancel.abort();
  };
  const watch = new ResizeObserver(() => {
    if (!steps.open || !steps.isConnected || !history.clientHeight) return stop();
    const box = history.getBoundingClientRect();
    const floor = Math.min(box.bottom, composer?.getBoundingClientRect().top ?? box.bottom);
    const row = steps.getBoundingClientRect();
    const room = row.top - box.top - 44;
    const delta = Math.min(row.bottom - floor + 16, room);
    const last = steps.lastElementChild?.getBoundingClientRect().bottom ?? row.bottom;
    const revealed = row.bottom >= last - 1;
    if (delta > 0) history.scrollTop += delta;
    if (room < 1 || revealed) stop();
  });
  for (const type of ["wheel", "pointerdown", "keydown"])
    history.addEventListener(type, stop, { passive: true, signal: cancel.signal });
  watch.observe(steps);
}

export function Steps({ run }: { run: Run }) {
  const { t } = useTranslation("chat");
  const live = run.status === "running";
  const now = useNow(live);
  const recent = run.recent ?? [];
  return (
    <details className="steps" onToggle={(e) => reveal(e.currentTarget)}>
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
