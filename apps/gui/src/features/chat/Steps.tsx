// A turn's summary under the message it posted (design/js/pages/main.js steps()): 进行中 while it runs
// and how many steps; its figures, the files it changed and its latest steps unfold below.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Run } from "../../lib/api";
import { fileNames } from "../../lib/format";
import { tip } from "../../ui/tooltip";
import { amount, contextShown, exact, recentSteps, tokenSum, useDuration, useRunSeconds } from "../runs/format";
import { ActionLine, Roll } from "../runs/RunParts";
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
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    watch.disconnect();
    cancel.abort();
  };
  const step = () => {
    frame = 0;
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
  };
  const watch = new ResizeObserver(() => {
    if (!frame) frame = requestAnimationFrame(step);
  });
  for (const type of ["wheel", "pointerdown", "keydown"])
    history.addEventListener(type, stop, { passive: true, signal: cancel.signal });
  watch.observe(steps);
}

export function Steps({ run }: { run: Run }) {
  const { t } = useTranslation(["chat", "common"]);
  const live = run.status === "running";
  const now = useNow(live);
  const duration = useDuration();
  const seconds = useRunSeconds(run, now);
  const elapsed = duration(seconds);
  const total = run.tokens ? tokenSum(run.tokens) : 0;
  const recent = recentSteps(run.steps, run.recent);
  const sep = t("common:listSeparator");
  return (
    <details className="steps" onToggle={(e) => reveal(e.currentTarget)}>
      <summary className="steps-head" {...tip(t("run.recent"))}>
        {live ? (
          <span className="rhythm">
            <Icon name="steps" size={15} />
            {t("run.live")}
          </span>
        ) : (
          <Icon name="steps" size={15} />
        )}
        <span>
          <Roll as="span" value={run.steps} /> {t("run.stepUnit", { count: run.steps })}
        </span>
        <span className="steps-sep" aria-hidden="true">
          ·
        </span>
        <time>{elapsed}</time>
        <Icon name="chevron-right" size={12} />
      </summary>
      <div className="steps-list">
        <div className="between">
          <span className="steps-status line">
            <span className="good">
              <Icon name={live ? "activity" : "done"} size={15} />
            </span>
            {live ? t("run.live") : t("run.done")}
          </span>
        </div>
        {(run.context || run.files.length > 0) && (
          <div className="steps-meta">
            {run.context && (
              <span>
                {t("run.context")} {contextShown(run.context)}
              </span>
            )}
            {run.context && run.files.length > 0 && " · "}
            {run.files.length > 0 && (
              <span {...tip(run.files.join("\n"))}>
                {t("run.files", { count: run.files.length })}: {fileNames(run.files).join(sep)}
              </span>
            )}
          </div>
        )}
        {recent.length > 0 && (
          <div className="steps-trace">
            {recent.map((s) => (
              <ActionLine key={s.seq} action={s.action} />
            ))}
          </div>
        )}
        {total > 0 && (
          <div className="between steps-foot">
            <span {...tip(t("run.tokensTitle", { n: exact(total) }))}>
              {amount(total)} {t("run.tokenUnit")}
            </span>
          </div>
        )}
      </div>
    </details>
  );
}
