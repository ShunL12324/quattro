// The members, one row each (design/js/pages/team.js members()): portrait, name, and on the right
// what is unusual. A working member's row shows its steps and tokens with its mark and time. Every row
// unfolds in place (one at a time): a working member into its current action, which carries the
// counts while open, and its earlier steps; any other into its role and what it waits for or how long
// it has been idle. Every card ends with the model and context and 成员详情 (the member's page, run
// log included); a working card also with 停止本轮.
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { reduced } from "../../design/motion";
import i18n from "../../i18n";
import { ENGINES, errorText, type Member, type Waiting } from "../../lib/api";
import { focusComposer } from "../../lib/focus";
import { roleLabel } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { StatusMark } from "../../ui/Status";
import { tip } from "../../ui/tooltip";
import { useNow } from "../chat/runs";
import { countText, currentAction, useLastRun, useLiveRun, waitingText } from "../runs/format";
import { ModelRow, Progress, RunCounts } from "../runs/RunParts";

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
  const { t } = useTranslation("members");
  const [open, setOpen] = useState<string | null>(null);
  const list = useRef<HTMLElement>(null);
  // the scroll fades: at the top once scrolled, at the bottom while there is more
  const edges = () => {
    const el = list.current;
    if (!el) return;
    el.classList.toggle("scrolled", el.scrollTop > 1);
    el.classList.toggle("more", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const watch = new ResizeObserver(edges);
    watch.observe(el);
    for (const row of el.children) watch.observe(row);
    return () => watch.disconnect();
  }, [members, open]);
  return (
    <>
      {/* the title stays in view; only the rows below it scroll */}
      <div className="section-title" data-tauri-drag-region="deep">
        <div className="section-caption">
          <h3 title={t("list.count", { count: members.length })}>{t("list.title")}</h3>
          <span className="team-count">{members.length}</span>
        </div>
        <button type="button" className="tool mini" title={t("list.add")} aria-label={t("list.add")} onClick={onAdd}>
          <Icon name="invite" size={16} />
        </button>
      </div>
      <section
        ref={list}
        className="team-list"
        aria-label={t("list.title")}
        onScroll={edges}
        // the viewport is sized from the collapsed rows (at least six), so an opening card scrolls
        // the list and never moves the tabs below (design/css/tasks.css)
        style={{ "--team-count": members.length } as CSSProperties}
      >
        {members.map((m) => (
          <MemberRow
            key={m.id}
            groupId={groupId}
            m={m}
            form={forms[m.name]}
            open={open === m.name}
            onToggle={() => setOpen((cur) => (cur === m.name ? null : m.name))}
          />
        ))}
      </section>
    </>
  );
}

function MemberRow({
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
  const { t } = useTranslation(["members", "common", "chat"]);
  const api = useStore((s) => s.api)!;
  const working = m.status === "working";
  const waiting = waitingOf(m);
  const { run, recent } = useLiveRun(groupId, m, open);
  // every row unfolds; a working member whose turn is known shows that turn
  const live = working && run !== undefined;
  const shown = open;
  const last = useLastRun(groupId, m, open && !live);
  const row = useRef<HTMLElement>(null);
  const summaryRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const el = row.current;
    if (!shown || !el) return;
    fit(el);
    // the card is fitted again when the window, the panel or the card's content changes size
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit(el, false));
    };
    const watch = new ResizeObserver(refit);
    const panel = el.closest(".panel");
    if (panel) watch.observe(panel);
    for (const part of el.querySelectorAll(".member-body > *, .progress > *")) watch.observe(part);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  }, [shown]);
  const act = async (a: "stop" | "retry") => {
    setBusy(true);
    try {
      await api.memberAction(groupId, m.name, a);
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const mention = () => {
    actions.draft(groupId, (d) => {
      const sep = d.text && !/\s$/.test(d.text) ? " " : "";
      return { text: `${d.text}${sep}@${m.name} ` };
    });
    actions.setView("chat");
    requestAnimationFrame(focusComposer);
  };
  const contextItems: Action[] = [
    { id: "profile", label: t("live.profile"), icon: "person", onSelect: () => actions.setView("member", m.name) },
    { id: "mention", label: t("live.mention", { name: m.name }), icon: "at", onSelect: mention },
    { id: "log", label: t("live.log"), icon: "run", onSelect: () => actions.showMemberLog(m.name) },
  ];
  if (working) {
    contextItems.push({
      id: "stop",
      label: t("live.stop"),
      icon: "stop",
      separatorBefore: true,
      destructive: true,
      disabled: busy,
      onSelect: () => void act("stop"),
    });
  } else if (m.status === "error") {
    contextItems.push({
      id: "retry",
      label: t("common:action.retry"),
      icon: "retry",
      separatorBefore: true,
      disabled: busy,
      onSelect: () => void act("retry"),
    });
  }
  const role = roleLabel(m);
  const current = currentAction(m);
  const engine = ENGINES.find((e) => e[0] === m.engine)?.[1] ?? m.engine;
  // one line for every state: name, then a dot (solid working, hollow waiting) and a rough time;
  // who it is and what it does are in the tip, the details when it unfolds
  const doing = current ? `${i18n.t(`chat:run.now.${current.kind}`)} ${current.target}`.trim() : "";
  // the marks are icons only: the tip says what they mean ("已工作 8 分钟", "已等 5 小时", "8 分钟后唤醒")
  const now = useNow(open || live || !!waiting, 60_000);
  const since = live ? workedText(run.started_at, now) : waiting ? waitedText(waiting, now) : "";
  const hint = [
    m.name,
    role,
    engine,
    since,
    live ? doing : waiting ? waitingText(waiting) : "",
    live ? countText(run) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const state = waiting ? "waiting" : working ? "working" : "";
  const value = state ? (
    <span className={`member-state ${waiting?.kind === "boss" ? "attention" : ""}`}>
      {live && <RunCounts run={run} inRow />}
      <StatusMark state={state} />
      {live ? (
        <Elapsed since={run.started_at} />
      ) : waiting ? (
        <WaitedTime w={waiting} />
      ) : (
        <span className="member-preparing">{t("chat:run.preparing")}</span>
      )}
    </span>
  ) : m.status === "error" || m.status === "stopped" ? (
    // the row's outcome; the open card says it in its body instead (design/css/tasks.css)
    <span className={`line member-outcome ${m.status === "error" ? "alert" : ""}`}>
      <Icon name={m.status === "error" ? "warning" : "stop"} size={14} />
      {t(m.status === "error" ? "list.error" : "list.stopped")}
    </span>
  ) : null;
  // its page is open (a modal over the window): the row stays marked meanwhile
  const profiled = useStore((s) => s.view === "member" && s.focusMember === m.name);
  const idleFor = last?.ended_at ? Math.max(0, (now - Date.parse(last.ended_at)) / 1000) : null;
  return (
    <article
      ref={row}
      className={`member ${state} ${shown ? "open" : ""}`}
      aria-current={profiled ? "true" : undefined}
      data-status={live ? "live" : m.status}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
    >
      <button
        ref={summaryRef}
        type="button"
        className="member-summary"
        aria-expanded={shown}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          setMenuPos(anchorFromElement(e.currentTarget));
        }}
        {...tip(hint)}
      >
        <span className="portrait">
          <Avatar form={form} size="md" />
        </span>
        <b className="clip">{m.name}</b>
        {m.is_lead && (
          <span className="crown-mark" title={t("common:role.lead")} aria-label={t("common:role.lead")}>
            <Icon name="crown" size={14} />
          </span>
        )}
        {/* an open card that is not working names the role beside the name (shown only open) */}
        {!live && m.role && !(m.is_lead && m.role === t("common:role.lead")) && (
          <small className="member-role clip">{m.role}</small>
        )}
        {/* a state pushes itself to the end (.member-state); other values follow a filler */}
        {!state && <span className="fill" />}
        {value}
      </button>
      <div className="unfold" inert={!shown}>
        <div>
          <div className="member-body stack">
            {live ? (
              <Progress run={run} recent={recent} current={current} />
            ) : (
              <div className="progress stack">
                {waiting ? (
                  <WaitingFor w={waiting} />
                ) : (
                  <span className="member-idle">
                    {m.status === "error"
                      ? t("list.error")
                      : m.status === "stopped"
                        ? t("list.stopped")
                        : working
                          ? t("idle.preparing")
                          : idleFor === null
                            ? t("idle.plain")
                            : idleFor < 60
                              ? t("idle.justNow")
                              : t("idle.since", { time: rough(idleFor) })}
                  </span>
                )}
              </div>
            )}
            {/* the previous turn's context, unless the engine or the session has changed since */}
            <ModelRow
              m={m}
              last={!working}
              // preparing a turn shows no figure rather than the previous turn's
              context={
                live ? run.context : !working && last && last.engine === m.engine && m.session_id ? last.context : null
              }
            />
            <div className="line member-tools">
              <button
                type="button"
                className="btn mini ghost member-details"
                onClick={() => actions.setView("member", m.name)}
              >
                <Icon name="person" size={14} />
                {t("live.profile")}
              </button>
              <span className="fill" />
              {/* a turn being prepared can be stopped too, as on the member page */}
              {working && (
                <button type="button" className="btn mini ghost" disabled={busy} onClick={() => void act("stop")}>
                  <Icon name="stop" size={14} />
                  {t("live.stop")}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      {menuPos && (
        <ContextMenu
          label={t("live.actions")}
          items={contextItems}
          pos={menuPos}
          onClose={(refocus) => {
            setMenuPos(null);
            if (refocus) summaryRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </article>
  );
}

/** What a member waits for while idle; null otherwise. */
const waitingOf = (m: Member) => (m.status === "idle" && m.waiting) || null;

const WAIT_ICON: Record<Waiting["kind"], string> = {
  wakeup: "wake",
  card: "clock",
  process: "process",
  review: "stage-review",
  boss: "beacon",
};

/** The waiting detail: what it waits for, with the kind's icon, in full. */
function WaitingFor({ w }: { w: Waiting }) {
  return (
    <div className="line waiting-for">
      <Icon name={WAIT_ICON[w.kind] ?? "clock"} size={14} />
      <span>{waitingText(w)}</span>
    </div>
  );
}

/** A rough span: 刚刚, N 分钟, N 小时 (no ticking seconds in a list). */
function rough(seconds: number, ahead = false) {
  const key = seconds < 60 ? "now" : seconds < 3600 ? "minutes" : "hours";
  const count = key === "minutes" ? Math.floor(seconds / 60) : Math.floor(seconds / 3600);
  return i18n.t(`members:time.${ahead ? "in" : "for"}.${key}`, { count });
}

/** How long a waiting member has waited (a time wake-up: how long until it fires), by the minute. */
function WaitedTime({ w }: { w: Waiting }) {
  const now = useNow(true, 60_000);
  const at = Date.parse(w.until ?? w.since);
  const seconds = Math.max(0, Math.round(Math.abs(at - now) / 1000));
  const ahead = !!w.until && at > now;
  return <time dateTime={w.until ?? w.since}>{rough(seconds, ahead)}</time>;
}

/** "已工作 8 分钟" (or that it just started), for the row's tip. */
function workedText(since: string, now: number) {
  const seconds = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  return seconds < 60 ? i18n.t("members:time.justStarted") : i18n.t("members:time.worked", { time: rough(seconds) });
}

/** "已等 5 小时", or "8 分钟后唤醒" for a wake-up still to come, for the row's tip. */
function waitedText(w: Waiting, now: number) {
  const at = Date.parse(w.until ?? w.since);
  const seconds = Math.max(0, Math.round(Math.abs(at - now) / 1000));
  return w.until && at > now
    ? i18n.t("members:time.wakes", { time: rough(seconds, true) })
    : i18n.t("members:time.waited", { time: rough(seconds) });
}

/** How long a working member's turn has run, by the minute. */
function Elapsed({ since }: { since: string }) {
  const now = useNow(true, 60_000);
  return <time className="elapsed">{rough(Math.max(0, Math.round((now - Date.parse(since)) / 1000)))}</time>;
}

/** Fits the open card (design/js/interactions.js fitMember): the members' viewport keeps its size,
 *  so the tabs never move; the card's middle scrolls when its details exceed the room left after a
 *  neighbouring row (kept when there are more than six members), and the list scrolls with the
 *  unfolding card so the card comes into view. */
function fit(member: HTMLElement, follow = true) {
  const list = member.closest<HTMLElement>(".team-list");
  const fold = member.querySelector<HTMLElement>(".unfold");
  const body = member.querySelector<HTMLElement>(".member-body");
  const progress = member.querySelector<HTMLElement>(".progress");
  if (!list || !fold || !body) return;
  const style = getComputedStyle(list);
  const inset = parseFloat(style.paddingBlockStart) || 0;
  const bottom = parseFloat(style.paddingBlockEnd) || 0;
  const fade = parseFloat(style.getPropertyValue("--team-fade")) || 0;
  const rows = [...list.querySelectorAll<HTMLElement>(".member")];
  const stride = (row: HTMLElement) => row.querySelector<HTMLElement>(".member-summary")?.offsetHeight ?? 0;
  const before = rows.slice(0, rows.indexOf(member));
  const offset = inset + before.reduce((s, row) => s + stride(row), 0);
  const neighbour = before[before.length - 1] ?? rows[1];
  const cap = list.clientHeight;
  const reserve = neighbour && rows.length > 6 ? stride(neighbour) : 0;
  // only the history scrolls; a card without one is all fixed
  const fixed = stride(member) + body.offsetHeight - (progress?.offsetHeight ?? 0);
  if (progress) progress.style.maxHeight = `${Math.max(20, cap - fixed - reserve - fade - bottom)}px`;
  const bodyHeight = body.offsetHeight;
  const height = stride(member) + bodyHeight;
  let start = 0;
  if (offset + height + bottom > cap) {
    start = offset;
    for (const row of before.reverse()) {
      if (offset - start + stride(row) + height + fade + bottom > cap) break;
      start -= stride(row);
    }
    start = Math.max(0, start - fade);
  }
  if (!follow) {
    list.scrollTop = start;
    return;
  }
  // scroll with the expanding grid (an early scrollTo would clamp to the collapsed list's range)
  const from = list.scrollTop;
  const initial = fold.offsetHeight;
  const align = () => {
    if (!member.isConnected || !member.classList.contains("open")) return;
    const folding =
      !reduced() && fold.getAnimations().some((a) => (a as CSSTransition).transitionProperty === "grid-template-rows");
    const fraction = folding && bodyHeight > initial ? (fold.offsetHeight - initial) / (bodyHeight - initial) : 1;
    list.scrollTop = from + (start - from) * fraction;
    if (folding) requestAnimationFrame(align);
  };
  align();
}
