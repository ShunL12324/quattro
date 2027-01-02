// A turn's figures and steps as design/ draws them in the chat and the members (design/js/pages/
// team.js: metrics(), activity(), usage()): counters whose digits roll, the action line (replaced in
// place when it changes), and the unfolded usage. Data: ./format.

import { type CSSProperties, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { arrive, reveal, roll } from "../../design/motion";
import { type Action, type Run } from "../../lib/api";
import { fileNames } from "../../lib/format";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { amount, brief, contextShown, exact, recentSteps, tokenSum, useDuration, useRunSeconds } from "./format";

/** The icon of each kind of step. */
const ACTION_ICON: Record<Action["kind"], string> = {
  read: "search",
  search: "search",
  edit: "edit",
  write: "edit",
  run: "terminal",
  web: "link",
  think: "lamp",
  tool: "dial",
};

/** A value whose changed digits roll in place (design/js/kit.js roll). */
export function Roll({
  value,
  as: Tag = "b",
  className,
}: {
  value: string | number;
  as?: "b" | "time" | "span";
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const text = String(value);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.dataset.value === undefined) {
      el.textContent = text;
      el.dataset.value = text;
    } else roll(el, text);
  }, [text]);
  // the text is written by the effect above: React keeps no children here
  return <Tag ref={ref as never} className={className} />;
}

/** "8分 46秒", "45秒", "1时 3分" in the app's language. */
export function Duration({ seconds }: { seconds: number }) {
  return <time>{useDuration()(seconds)}</time>;
}

/** Steps · tokens (or how full the context is) · time; the digits roll as they change. A running
 *  turn's time ticks by itself unless the caller passes `now`. */
function RunMetrics({ run, now }: { run: Run; now?: number }) {
  const { t } = useTranslation("chat");
  const duration = useDuration();
  const seconds = useRunSeconds(run, now);
  const total = run.tokens ? tokenSum(run.tokens) : 0;
  return (
    <span className="metrics">
      <span>
        <Roll value={run.steps} /> {t("run.stepUnit", { count: run.steps })}
      </span>
      {total ? (
        <span className="metrics-amount" {...tip(t("run.tokensTitle", { n: exact(total) }))}>
          <Roll value={amount(total)} /> {t("run.tokenUnit")}
        </span>
      ) : run.context ? (
        <span className="metrics-amount">
          {t("run.context")} <Roll value={contextShown(run.context)} />
        </span>
      ) : null}
      <Roll as="time" value={duration(seconds)} />
    </span>
  );
}

/** One step: its kind's icon and verb, then the file or command; a long command keeps the program
 *  and its last argument and is clipped in the middle. `null`: the member is still preparing.
 *  `live`: a new action replaces the line in place. */
export function ActionLine({ action, live = false }: { action: Action | null; live?: boolean }) {
  const { t } = useTranslation("chat");
  const ref = useRef<HTMLSpanElement>(null);
  const key = action ? `${action.kind}\n${action.target}` : "";
  const seen = useRef(key);
  useLayoutEffect(() => {
    if (live && seen.current !== key) reveal(ref.current);
    seen.current = key;
  }, [key, live]);
  if (!action)
    return (
      <span ref={ref} className="action">
        {t("run.preparing")}
      </span>
    );
  const verb = live ? t(`run.now.${action.kind}`) : t(`run.action.${action.kind}`);
  if (live) {
    const text = brief(action);
    const target =
      action.kind === "run"
        ? text.split(" ", 2).join(" ")
        : action.kind === "write"
          ? text.split(/[\\/]/).pop()
          : text.replace(/^https?:\/\/([^/]+).*$/i, "$1");
    return (
      <span ref={ref} className="action">
        <span className="clip">
          {verb}
          {target && " " + target}
        </span>
      </span>
    );
  }
  const words = brief(action).split(" ").filter(Boolean);
  const tail = words.pop();
  const first = words.shift();
  return (
    <span ref={ref} className="action" {...tip(`${verb} ${action.target}`.trim())}>
      <Icon name={ACTION_ICON[action.kind]} size="inline" />
      <span className="verb">{verb}</span>
      {tail && (
        <span className="command">
          {first && <span>{first} </span>}
          {words.length > 0 && <span className="clip">{words.join(" ")} </span>}
          <span className="clip">{tail}</span>
        </span>
      )}
    </span>
  );
}

const PARTS = ["input", "cache_read", "cache_write", "output"] as const;

/** The live turn: the newest reported step; behind one line the earlier steps, changed files and usage figures. */
export function Usage({
  run,
  recent,
  fallbackAction,
}: {
  run: Run;
  recent: Action[] | null;
  fallbackAction?: Action | null;
}) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const steps = recentSteps(run.steps, recent);
  const latest = steps.length > 0 ? steps[steps.length - 1] : null;
  const earlier = steps.length > 1 ? steps.slice(0, -1) : [];
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef<Set<number>>(new Set());
  useLayoutEffect(() => {
    // steps rendered from now on are new ones (children's effects run before this one)
    if (ref.current) ref.current.dataset.shown = "1";
  }, []);
  return (
    <div ref={ref} className="usage">
      {latest ? (
        <Step key={latest.seq} seq={latest.seq} action={latest.action} seen={seen} current />
      ) : fallbackAction !== undefined ? (
        <div className="usage-line usage-now">
          <ActionLine action={fallbackAction} />
        </div>
      ) : null}
      <button type="button" className="profile-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("run.usage.details")}
        <span className="fill" />
        <Icon name="chevron-down" size="inline" />
      </button>
      <Unfold open={open}>
        <UsageDetails run={run} earlier={earlier} seen={seen} />
      </Unfold>
    </div>
  );
}

function UsageDetails({
  run,
  earlier,
  seen,
}: {
  run: Run;
  earlier: ReturnType<typeof recentSteps>;
  seen: RefObject<Set<number>>;
}) {
  const { t } = useTranslation("chat");
  const tokens = run.tokens;
  const ctx = run.context;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.dataset.shown = "1";
  }, []);
  return (
    <div ref={ref} className="usage-details">
      {earlier.length > 0 && (
        <>
          <b className="usage-steps">{t("run.usage.priorSteps")}</b>
          {earlier.map((s) => (
            <Step key={s.seq} seq={s.seq} action={s.action} seen={seen} />
          ))}
        </>
      )}
      {run.files.length > 0 && (
        <div className="usage-line usage-files">
          <span>{t("run.usage.files", { count: run.files.length })}</span>
          <span className="clip usage-fill" {...tip(run.files.join("\n"))}>
            {fileNames(run.files).join(" · ")}
          </span>
        </div>
      )}
      <div className="usage-figures">
        <RunMetrics run={run} />
        {tokens && (
          <div className="parts">
            {PARTS.filter((k) => tokens[k] > 0).map((k) => (
              <span key={k}>
                {t(`run.usage.${k}`)}
                <b>{exact(tokens[k])}</b>
              </span>
            ))}
          </div>
        )}
        {ctx && <ContextLine ctx={ctx} />}
      </div>
    </div>
  );
}

/** One reported step; only a step not seen before arrives while the list is shown. */
function Step({
  seq,
  action,
  seen,
  current = false,
}: {
  seq: number;
  action: Action;
  seen: RefObject<Set<number>>;
  current?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    // the first steps are there with the list; a step moving from current to earlier was already seen
    if (el?.parentElement?.dataset.shown && !seen.current.has(seq)) arrive(el, 0, 4);
    seen.current.add(seq);
  }, [seen, seq]);
  return (
    <div ref={ref} className={`usage-line${current ? " usage-now" : ""}`}>
      <span className="seq">{seq}</span>
      <ActionLine action={action} />
    </div>
  );
}

/** How full the context is: a bar when its size is known, and the count. */
function ContextLine({ ctx }: { ctx: NonNullable<Run["context"]> }) {
  const { t } = useTranslation("chat");
  return (
    <div className="usage-line">
      <span>{t("run.usage.context")}</span>
      <span className="usage-fill">
        {ctx.size ? <span className="context-bar" style={{ "--percent": contextShown(ctx) } as CSSProperties} /> : null}
      </span>
      {exact(ctx.used)}
      {ctx.size ? ` / ${exact(ctx.size)}` : ""}
    </div>
  );
}
