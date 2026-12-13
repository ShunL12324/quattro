// The members, one row each (design/js/pages/team.js members()): portrait, name, and on the right
// what is unusual. A working member's row shows its steps and tokens with the dot and the time, and
// unfolds (one at a time) into its current action, which carries the counts while open, its earlier
// steps, the tools and the folded usage. A waiting member unfolds into what it waits for.
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { reduced } from "../../design/motion";
import i18n from "../../i18n";
import { ENGINES, errorText, type Member, type Waiting } from "../../lib/api";
import { roleLabel } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { StatusMark, StatusSummary } from "../../ui/Status";
import { tip } from "../../ui/tooltip";
import { useNow } from "../chat/runs";
import { countText, currentAction, useLiveRun } from "../runs/format";
import { Progress, RunCounts } from "../runs/RunParts";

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
  const working = members.filter((m) => m.status === "working").length;
  const waiting = members.filter(waitingOf).length;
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
      <div className="section-title">
        <div className="section-caption">
          <h3 title={t("list.count", { count: members.length })}>{t("list.title")}</h3>
          <StatusSummary working={working} waiting={waiting} />
        </div>
        <button className="tool mini" title={t("list.add")} aria-label={t("list.add")} onClick={onAdd}>
          <Icon name="plus" size={15} />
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
  // a working member whose turn is known, and a waiting one, unfold; any other row opens its page
  const live = working && run !== undefined;
  const expandable = live || !!waiting;
  const shown = expandable && open;
  const row = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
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
  const role = roleLabel(m);
  const current = currentAction(m);
  const engine = ENGINES.find((e) => e[0] === m.engine)?.[1] ?? m.engine;
  // one line for every state: name, then a dot (solid working, hollow waiting) and a rough time;
  // who it is and what it does are in the tip, the details when it unfolds
  const doing = current ? `${i18n.t(`chat:run.now.${current.kind}`)} ${current.target}`.trim() : "";
  // the marks are icons only: the tip says what they mean ("已工作 8 分钟", "已等 5 小时", "8 分钟后唤醒")
  const now = useNow(live || !!waiting, 60_000);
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
      {live ? <Elapsed since={run.started_at} /> : waiting ? <WaitedTime w={waiting} /> : t("chat:run.preparing")}
    </span>
  ) : m.status === "error" ? (
    <span className="line alert">
      <Icon name="warning" size={14} />
      {t("list.error")}
    </span>
  ) : m.status === "stopped" ? (
    <small>{t("list.stopped")}</small>
  ) : null;
  return (
    <article ref={row} className={`member ${state} ${shown ? "open" : ""}`} data-status={live ? "live" : m.status}>
      <button
        type="button"
        className="member-summary"
        aria-expanded={expandable ? shown : undefined}
        onClick={expandable ? onToggle : () => actions.setView("member", m.name)}
        {...tip(hint)}
      >
        <span className="portrait">
          <Avatar form={form} size="md" />
        </span>
        <b className="clip">{m.name}</b>
        {m.is_lead && <small>{t("common:role.lead")}</small>}
        {/* a state pushes itself to the end (.member-state); other values follow a filler */}
        {!state && <span className="fill" />}
        {value}
      </button>
      {expandable && (
        <div className="unfold" inert={!shown}>
          <div>
            <div className="member-body stack">
              {live ? (
                <Progress
                  m={m}
                  run={run}
                  recent={recent}
                  current={current}
                  onResize={() => row.current && fit(row.current)}
                  tools={
                    <>
                      <Actions
                        label={t("live.actions")}
                        compact
                        items={[
                          {
                            id: "profile",
                            label: t("live.profile"),
                            icon: "person",
                            key: "D",
                            onSelect: () => actions.setView("member", m.name),
                          },
                          {
                            id: "log",
                            label: t("live.log"),
                            icon: "terminal",
                            key: "L",
                            onSelect: () => actions.showMemberLog(m.name),
                          },
                        ]}
                      />
                      <button type="button" className="btn mini ghost" disabled={busy} onClick={() => void act("stop")}>
                        <Icon name="stop" size={14} />
                        {t("live.stop")}
                      </button>
                    </>
                  }
                />
              ) : (
                waiting && (
                  <>
                    <div className="progress stack">
                      <WaitingFor w={waiting} />
                    </div>
                    <div className="line member-tools">
                      <button
                        type="button"
                        className="btn mini ghost"
                        onClick={() => actions.setView("member", m.name)}
                      >
                        <Icon name="person" size={14} />
                        {t("live.profile")}
                      </button>
                    </div>
                  </>
                )
              )}
            </div>
          </div>
        </div>
      )}
      {m.status === "error" && (
        <button type="button" className="btn mini" disabled={busy} onClick={() => void act("retry")}>
          <Icon name="retry" size={14} />
          {t("common:action.retry")}
        </button>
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

/** "等待：cargo build", "等 #196：<title>", "等负责人审核 #105", "待你决定 #111" (no number without a card). */
function waitingText(w: Waiting) {
  const n = w.card !== null ? ` #${w.card}` : "";
  if (w.kind === "review") return i18n.t("members:waiting.review") + n;
  if (w.kind === "boss") return i18n.t("members:waiting.boss") + n;
  if (w.kind === "card" && w.card !== null) return i18n.t("members:waiting.card", { card: w.card, what: w.what });
  return w.what ? i18n.t("members:waiting.other", { what: w.what }) : i18n.t("members:waiting.wakeup");
}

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
  // a wake-up still to come reserves the "后" column for the whole list (design/css/tasks.css)
  return (
    <time dateTime={w.until ?? w.since} data-until={ahead ? "" : undefined}>
      {rough(seconds, ahead)}
    </time>
  );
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
  if (!list || !fold || !body || !progress) return;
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
  const fixed = stride(member) + body.offsetHeight - progress.offsetHeight;
  let room = Math.max(80, cap - fixed - reserve - fade - bottom);
  // with the usage open at the bottom, the scrolled middle starts at a whole step
  if (progress.querySelector(".usage:not([hidden])") && progress.scrollHeight > room) {
    const origin = progress.getBoundingClientRect().top - progress.scrollTop;
    for (const step of progress.querySelectorAll<HTMLElement>(".recent .line, .member-tools")) {
      const remaining = progress.scrollHeight - Math.round(step.getBoundingClientRect().top - origin);
      if (remaining <= room) {
        room = remaining;
        break;
      }
    }
  }
  progress.style.maxHeight = `${room}px`;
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
