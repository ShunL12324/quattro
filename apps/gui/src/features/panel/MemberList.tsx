// The members, one row each: portrait, name, role, and whether it is working. A working member is a
// card that unfolds into its running turn: the current step, how long it has run, how many steps,
// the files it changed (the daemon counts them on the run) and its last few actions (the tail of the
// turn's log).
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, BusyBadge, Icon } from "../../design";
import { type Member } from "../../lib/api";
import { activityLabel, fileName, roleLabel, toolKind } from "../../lib/format";
import { readableRun, type RunStep } from "../../lib/runlog";
import { actions, liveKey, useStore } from "../../lib/store";

/** Log lines read from the end of a running turn's log when unfolded (each is one engine event). */
const TAIL = 80;
/** At most one log read per this many ms while the activity changes. */
const EVERY_MS = 1500;
/** Last actions shown in an unfolded card. */
const SHOWN = 5;
/** Changed files named before "+N". */
const FILES_SHOWN = 4;

const STEP_ICON: Partial<Record<RunStep["kind"], string>> = {
  cmd: "terminal",
  edit: "edit",
  read: "search",
  say: "send",
  text: "chat",
  error: "warning",
};

/** Seconds since an ISO time, re-rendered every second while mounted. */
function useElapsed(iso: string | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!iso) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [iso]);
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return isNaN(t) ? null : Math.max(0, Math.floor((now - t) / 1000));
}

/** A step said briefly, for one narrow line: a command without its tool's name or a leading
 *  `cd <dir> &&` (or git's `-C <dir>`), a file by its name; other states as activityLabel says them. */
function brief(step: string): string {
  const m = step.trim().match(/^([\w .-]+?):\s*([\s\S]*)$/);
  if (!m) return activityLabel(step);
  const [, tool, arg] = m;
  const kind = toolKind(tool);
  if (kind === "run") {
    const cmd = arg.replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/, "").trim();
    // `git -C <dir> …` says the same as `git …` here
    const said = cmd.replace(/^git\s+-C\s+(?:"[^"]*"|'[^']*'|\S+)/, "git");
    return (said.split(/\r?\n/).find((l) => l.trim()) ?? said).replace(/\s+/g, " ");
  }
  if ((kind === "edit" || kind === "read") && arg) return fileName(arg);
  return activityLabel(step);
}

/** Hours, minutes and seconds of a span. */
const hms = (secs: number) => ({ h: Math.floor(secs / 3600), m: Math.floor((secs % 3600) / 60), s: secs % 60 });

/** A working member's running turn (kept current by run events; read once if none came yet) and,
 *  when `detailed`, the steps at the tail of its log (re-read as its activity changes). */
function useLiveRun(groupId: number, member: string, activity: string, detailed: boolean) {
  const api = useStore((s) => s.api)!;
  const run = useStore((s) => s.liveRuns[liveKey(groupId, member)]);
  const [steps, setSteps] = useState<RunStep[] | null>(null);
  const last = useRef(0);
  const runId = run?.id;
  useEffect(() => {
    if (runId !== undefined) return;
    let live = true;
    api.runs(groupId, member).then(
      (runs) => {
        const running = runs.find((r) => r.status === "running");
        if (live && running) actions.liveRun(running);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, groupId, member, runId]);
  useEffect(() => {
    if (runId === undefined || !detailed) return;
    let live = true;
    const timer = setTimeout(
      async () => {
        last.current = Date.now();
        try {
          const log = await api.runLog(groupId, runId, TAIL);
          if (live) setSteps(readableRun(log));
        } catch {
          // the turn just ended: the row goes with it
        }
      },
      Math.max(0, last.current + EVERY_MS - Date.now()),
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, groupId, runId, activity, detailed]);
  return { run, steps };
}

export function MemberList({
  groupId,
  members,
  forms,
  onAdd,
}: {
  groupId: number;
  members: Member[];
  forms: Record<string, string>;
  onAdd: () => void;
}) {
  const { t } = useTranslation("panel");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (name: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  const working = members.filter((m) => m.status === "working").length;
  return (
    <section className="mlist" aria-label={t("members.title")}>
      <div className="panel-head">
        <Icon name="team" size={16} />
        <h2>{t("members.title")}</h2>
        <span className="panel-count">
          {t("members.count", { count: members.length })}
          {working > 0 && ` · ${t("members.working", { count: working })}`}
        </span>
        <span className="grow" />
        <button className="icon-btn ml-add" title={t("members.addTitle")} onClick={onAdd}>
          <Icon name="plus" size={16} />
        </button>
      </div>
      <div className="ml-rows">
        {members.map((m) =>
          m.status === "working" ? (
            <WorkingRow
              key={m.id}
              groupId={groupId}
              m={m}
              form={forms[m.name]}
              open={open.has(m.name)}
              onToggle={() => toggle(m.name)}
            />
          ) : (
            <button key={m.id} className="ml-row" onClick={() => actions.setView("member", m.name)}>
              <Avatar form={forms[m.name]} size="md" />
              <span className="ml-who">
                <span className="ml-name">{m.name}</span>
                <span className="ml-role">{roleLabel(m)}</span>
              </span>
              {m.status === "error" ? (
                <span className="ml-state ml-state--err">
                  <span className="err-dot" />
                  {t("members.state.error")}
                </span>
              ) : (
                <span className="ml-state">{t("members.state.idle")}</span>
              )}
            </button>
          ),
        )}
      </div>
    </section>
  );
}

/** How long a turn has run: "已 2 分 13 秒" in full; short, the largest unit or two ("2 分", "1 小时 2 分"). */
function Took({ secs, short = false }: { secs: number; short?: boolean }) {
  const { t } = useTranslation("panel");
  const { h, m, s } = hms(secs);
  if (!short) return h ? t("live.forH", { h, m }) : m ? t("live.forM", { m, s }) : t("live.forS", { s });
  return h ? t("live.shortH", { h, m }) : m ? t("live.shortM", { m }) : t("live.shortS", { s });
}

function WorkingRow({
  groupId,
  m,
  form,
  open,
  onToggle,
}: {
  groupId: number;
  m: Member;
  form?: string;
  open: boolean;
  onToggle: () => void;
}) {
  const { run, steps } = useLiveRun(groupId, m.name, m.activity, open);
  const secs = useElapsed(run?.started_at);
  return (
    <div className={`ml-card ${open ? "is-open" : ""}`}>
      <button type="button" className="ml-row ml-row--work" aria-expanded={open} onClick={onToggle}>
        <span className="ml-av">
          <Avatar form={form} size="md" typing />
          <BusyBadge />
        </span>
        <span className="ml-who">
          <span className="ml-line">
            <span className="ml-name">{m.name}</span>
            <span className="ml-role">{roleLabel(m)}</span>
          </span>
          <span className="ml-step" title={m.activity || undefined}>
            {brief(m.activity)}
          </span>
        </span>
        <span className="ml-state ml-state--work">{secs !== null && <Took secs={secs} short />}</span>
        <span className="ml-chev">
          <Icon name="chevron-down" size={14} />
        </span>
      </button>
      {open && <LiveBody m={m} secs={secs} count={run?.steps} files={run?.files ?? []} steps={steps} />}
    </div>
  );
}

function LiveBody({
  m,
  secs,
  count,
  files,
  steps,
}: {
  m: Member;
  secs: number | null;
  /** Steps so far, as the daemon counts them (unknown until the run is read). */
  count: number | undefined;
  files: string[];
  steps: RunStep[] | null;
}) {
  const { t } = useTranslation("panel");
  const recent = useMemo(() => (steps ?? []).filter((s) => s.kind in STEP_ICON).slice(-SHOWN), [steps]);
  return (
    <div className="ml-live">
      <div className="ml-facts">
        {secs !== null && (
          <span className="ml-fact">
            <Icon name="clock" size={13} />
            <Took secs={secs} />
          </span>
        )}
        {count !== undefined && (
          <>
            <span className="ml-fact">
              <Icon name="stages" size={13} />
              {t("live.steps", { count })}
            </span>
            <span className="ml-fact">
              <Icon name="edit" size={13} />
              {t("live.files", { count: files.length })}
            </span>
          </>
        )}
      </div>
      {files.length > 0 && (
        <div className="ml-files">
          {files.slice(-FILES_SHOWN).map((f) => (
            <span key={f} className="ml-file" title={f}>
              {fileName(f)}
            </span>
          ))}
          {files.length > FILES_SHOWN && <span className="ml-file ml-file--more">+{files.length - FILES_SHOWN}</span>}
        </div>
      )}
      <ol className="ml-steps">
        {(recent.length ? recent : [{ kind: "cmd", title: m.activity } as RunStep]).map((s, i, list) => (
          <li
            key={`${i}:${s.title}`}
            className={`ml-act ml-act--${s.kind} ${s.failed ? "is-failed" : ""} ${i === list.length - 1 ? "is-now" : ""}`}
          >
            <Icon name={i === list.length - 1 ? "stage-active" : (STEP_ICON[s.kind] ?? "more")} size={13} />
            <span className="ml-act-txt" title={s.title}>
              {s.kind === "say"
                ? t("live.said")
                : s.kind === "text" || s.kind === "error"
                  ? (s.title.split(/\r?\n/).find((l) => l.trim()) ?? "")
                  : s.path
                    ? fileName(s.path)
                    : brief(s.title)}
            </span>
          </li>
        ))}
      </ol>
      <button type="button" className="ml-more" onClick={() => actions.setView("member", m.name)}>
        {t("live.full")}
        <Icon name="arrow-right" size={13} />
      </button>
    </div>
  );
}
