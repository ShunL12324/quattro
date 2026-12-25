// The room of the open thread (features/office), and under it a line for each who does something: who asks the boss
// and who is stuck first, then who works, then who waits. Those at rest share one line at the end. Folded (while
// a tab below has the panel's height) only the ones who need the boss are left.
// - working: the current command and how long;
// - waiting: what for and how long (only waiting on the boss stands out, and 待你决定 opens it);
// - idle: name and role; error: the result and 重试 (only then); stopped: the result.
// Hovering or focusing a working row shows its whole command, the steps before it and the tokens; a click or
// Enter opens the member's page (over the panel); right-click or Shift+F10: mention, page, run log, stop.
import { type TFunction } from "i18next";
import {
  Activity,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon, Reshape } from "../../design";
import i18n from "../../i18n";
import { type Action as RunAction, ENGINES, errorText, type Member, type Waiting } from "../../lib/api";
import { focusComposer, jumpToMessage } from "../../lib/focus";
import { besideName, nameAndTitle, roleLabel, shownName } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { StatusMark } from "../../ui/Status";
import { tip } from "../../ui/tooltip";
import { useNow } from "../chat/runs";
import { point } from "../office/point";
import { Room, type Seated } from "../office/Room";
import { doing } from "../office/seats";
import { TurnBack } from "../office/TurnBack";
import { useEngineLimited } from "../quota/limits";
import { amount, countText, currentAction, tokenSum, useLiveRun, waitingText } from "../runs/format";
import { ActionLine } from "../runs/RunParts";

export function MemberList({
  groupId,
  members,
  forms,
  folded,
  onFold,
  onAdd,
}: {
  groupId: number;
  members: Member[];
  forms: Record<string, string>;
  folded: boolean;
  onFold: () => void;
  onAdd: () => void;
}) {
  const { t } = useTranslation(["members", "common"]);
  const list = useRef<HTMLElement>(null);
  // who has left the room is seen within a minute
  const now = useNow(true, 60_000);
  const seated = members.flatMap((m) => {
    const d = doing(m, now);
    return d ? [{ name: m.name, figure: forms[m.name], doing: d }] : [];
  });
  // (the same people for as long as nobody does something else: a step draws no room again)
  const key = JSON.stringify(seated);
  const people = useMemo(() => JSON.parse(key) as Seated[], [key]);
  const open = useCallback((name: string) => actions.setView("member", name), []);
  const busy = members.filter((m) => rank(m) < REST).sort((a, b) => rank(a) - rank(b));
  const rest = members.filter((m) => rank(m) === REST);
  // a team larger than the line at the end is listed there on demand
  const [all, setAll] = useState(false);
  const rows = folded ? busy.filter((m) => rank(m) < WORKS) : all ? [...busy, ...rest] : busy;
  const shown = rows.map((m) => m.id).join();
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
  }, [shown]);
  return (
    <>
      {/* the title stays in view; only the rows below it scroll */}
      <div className="section-title" data-tauri-drag-region="deep">
        <div className="section-caption">
          <button type="button" className="team-fold" aria-expanded={!folded} {...tip(t("list.fold"))} onClick={onFold}>
            <h3>{t("list.title")}</h3>
            <span className="team-count">{members.length}</span>
            <Icon name="chevron-down" size={14} />
          </button>
        </div>
        <TurnBack />
        <button type="button" className="tool mini" {...tip(t("list.add"))} aria-label={t("list.add")} onClick={onAdd}>
          <Icon name="invite" size={16} />
        </button>
      </div>
      <Activity mode={folded ? "hidden" : "visible"}>
        <Room id={groupId} people={people} team={members.length} known={members.length > 0} onOpen={open} />
      </Activity>
      <section
        ref={list}
        className="team-list"
        aria-label={t("list.title")}
        onScroll={edges}
        hidden={folded && !rows.length}
      >
        {rows.map((m) => (
          <MemberRow key={m.id} groupId={groupId} m={m} form={forms[m.name]} />
        ))}
        {!folded && rest.length > 0 && (
          <div className="team-rest">
            <small>{t("list.resting")}</small>
            {!all &&
              rest
                .slice(0, REST_SHOWN)
                .map((m) => <RestingMember key={m.id} groupId={groupId} m={m} form={forms[m.name]} />)}
            {rest.length > REST_SHOWN && (
              <button type="button" className="team-more" aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? t("common:action.collapse") : t("list.away", { count: rest.length - REST_SHOWN })}
              </button>
            )}
          </div>
        )}
      </section>
    </>
  );
}

/** Where a member stands in the list: who needs the boss first, the resting ones last. */
const WORKS = 2;
const REST = 4;
function rank(m: Member) {
  if (m.status === "error") return 1;
  if (m.status === "working") return WORKS;
  if (m.status === "idle" && m.waiting) return m.waiting.kind === "boss" ? 0 : 3;
  return REST;
}

/** How many resting members the line at the end shows by name. */
const REST_SHOWN = 8;

/** Puts @name at the end of the draft and goes there. */
function mention(groupId: number, name: string) {
  actions.draft(groupId, (d) => {
    const sep = d.text && !/\s$/.test(d.text) ? " " : "";
    return { text: `${d.text}${sep}@${name} ` };
  });
  actions.setView("chat");
  requestAnimationFrame(focusComposer);
}

/** What a right-click on a member offers. */
const menuOf = (t: TFunction<["members", "common", "chat"]>, groupId: number, name: string): Action[] => [
  { id: "mention", label: t("live.mention", { name }), icon: "at", onSelect: () => mention(groupId, name) },
  { id: "profile", label: t("live.profile"), icon: "person", onSelect: () => actions.setView("member", name) },
  { id: "log", label: t("live.log"), icon: "run", onSelect: () => actions.showMemberLog(name) },
];

/** Somebody at rest: the portrait and the name, in the line at the end. */
const RestingMember = memo(function RestingMember({ groupId, m, form }: { groupId: number; m: Member; form?: string }) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const open = useStore((s) => s.view === "member" && s.focusMember === m.name);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="resting"
        aria-current={open ? "true" : undefined}
        {...tip(
          [nameAndTitle(m), roleLabel(m), m.status === "stopped" ? t("list.stopped") : ""].filter(Boolean).join(" · "),
        )}
        onClick={() => actions.setView("member", m.name)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          setMenu(anchorFromElement(e.currentTarget));
        }}
      >
        <Avatar form={form} size="sm" />
        <span className="clip">{shownName(m.name)}</span>
      </button>
      {menu && (
        <ContextMenu
          label={t("live.actions")}
          items={menuOf(t, groupId, m.name)}
          pos={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) button.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
});

/** How long a hover rests on a working row before its peek opens (a pass over the list opens none). */
const PEEK_DELAY = 300;

/** (memoized: a member's step draws its own row only) */
const MemberRow = memo(function MemberRow({ groupId, m, form }: { groupId: number; m: Member; form?: string }) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const api = useStore((s) => s.api)!;
  const working = m.status === "working";
  const waiting = waitingOf(m);
  const [peek, setPeek] = useState(false);
  // the earlier steps are read only while the peek is open
  const { run, recent } = useLiveRun(groupId, m, peek);
  const live = working && run !== undefined;
  const main = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  // its page is open (over the panel): the row stays marked meanwhile
  const profiled = useStore((s) => s.view === "member" && s.focusMember === m.name);
  // a decision without a card: the question it asked
  const ask = useStore((s) =>
    waiting?.kind === "boss" && waiting.card === null
      ? (s.asks[groupId] ?? []).filter((a) => a.sender === m.name).pop()
      : undefined,
  );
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
  const open = () => actions.setView("member", m.name);
  // 待你决定: the card it waits on, or the question it asked
  const decide = () => {
    if (waiting?.card != null) actions.openCard(waiting.card);
    else if (ask) void jumpToMessage(groupId, ask.id);
    else open();
  };
  const contextItems = menuOf(t, groupId, m.name);
  if (working)
    contextItems.push({
      id: "stop",
      label: t("live.stop"),
      icon: "stop",
      separatorBefore: true,
      destructive: true,
      disabled: busy,
      onSelect: () => void act("stop"),
    });

  const role = besideName(m);
  const engine = ENGINES.find((e) => e[0] === m.engine)?.[1] ?? m.engine;
  const now = useNow(live || !!waiting, 60_000);
  const since = live ? workedText(run.started_at, now) : waiting ? waitedText(waiting, now) : "";
  const hint = [
    nameAndTitle(m),
    // (not the same word twice: "Nora · Backend · backend")
    roleLabel(m).toLowerCase() !== m.title?.toLowerCase() && roleLabel(m),
    engine,
    since,
    live ? countText(run) : waiting ? waitingText(waiting) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const state = working ? "working" : waiting ? "waiting" : m.status;
  // what the row looks like: a change glides (idle ↔ working, the counts arriving, a wait beginning)
  const shape = `${state} ${live ? "live" : m.status} ${waiting?.kind ?? ""}`;
  // its engine has used up its allowance: no new turns until it resets
  const limited = useEngineLimited(m.engine);
  const turnTokens = live && run.tokens ? tokenSum(run.tokens) : null;
  // the finished turns and the running one; left out when neither reported any (never a zero)
  const total = m.tokens_total == null && turnTokens === null ? null : (m.tokens_total ?? 0) + (turnTokens ?? 0);

  const counts = live && (
    <span className="member-counts">
      <span>
        {run.steps} {t("chat:run.stepUnit", { count: run.steps })}
      </span>
      {turnTokens !== null && (
        <>
          <em aria-hidden="true">·</em>
          <span>
            {t("row.thisTurn")} <b>{amount(turnTokens)}</b>
          </span>
        </>
      )}
      {total !== null && (
        <>
          <em aria-hidden="true">·</em>
          <span>
            {t("row.total")} <b>{amount(total)}</b>
          </span>
        </>
      )}
      {(turnTokens !== null || total !== null) && <span className="member-unit">{t("chat:run.tokenUnit")}</span>}
    </span>
  );

  // the peek: a working row, hovered a moment or focused
  const timer = useRef(0);
  const show = () => {
    window.clearTimeout(timer.current);
    if (working) timer.current = window.setTimeout(() => setPeek(true), PEEK_DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setPeek(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const peeking = peek && working;

  return (
    <article
      ref={row}
      className={`member ${state}`}
      aria-current={profiled ? "true" : undefined}
      data-status={live ? "live" : m.status}
      data-who={m.name}
      data-need={waiting?.kind === "boss" ? "ask" : m.status === "error" ? "stuck" : undefined}
      onPointerEnter={(e) => {
        point(e, m.name);
        show();
      }}
      onPointerLeave={(e) => {
        point(e, null);
        hide();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        hide();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
    >
      <button
        ref={main}
        type="button"
        className="member-summary"
        onClick={open}
        onFocus={() => working && setPeek(true)}
        onBlur={hide}
        onKeyDown={(e) => {
          if (e.key === "Escape" && peeking) {
            e.preventDefault();
            hide();
            return;
          }
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          hide();
          setMenuPos(anchorFromElement(e.currentTarget));
        }}
        {...(working ? { "aria-describedby": peekId(groupId, m.name) } : tip(hint))}
      >
        <span className="portrait" data-keep="portrait">
          <Avatar form={form} size="md" working={working} />
          {m.is_lead && (
            <span className="crown-mark" {...tip(t("common:role.lead"))} aria-label={t("common:role.lead")}>
              <Icon name="crown" size={10} />
            </span>
          )}
        </span>
        <span className="member-copy">
          <span className="member-line">
            <b className="clip" data-keep="name">
              {shownName(m.name)}
            </b>
            {limited && (
              <span
                className="member-limited"
                data-keep="limited"
                {...tip(t("row.limitedTip", { engine: ENGINES.find((e) => e[0] === m.engine)?.[1] ?? m.engine }))}
              >
                {t("row.limited")}
              </span>
            )}
            {role && <small className="member-role clip">{role}</small>}
            {working ? (
              <span className="member-doing">
                <ActionLine action={currentAction(m)} live />
              </span>
            ) : waiting?.kind === "boss" ? (
              <span className="member-why ask">
                <span className="clip">{t("row.asks")}</span>
              </span>
            ) : waiting ? (
              <span className="member-why">
                <Icon name={WAIT_ICON[waiting.kind] ?? "clock"} size={14} />
                <span className="clip">{waitingText(waiting)}</span>
              </span>
            ) : m.status === "error" || m.status === "stopped" ? (
              <span className={`member-why member-outcome ${m.status === "error" ? "alert" : ""}`}>
                <Icon name={m.status === "error" ? "warning" : "stop"} size={14} />
                <span className="clip">{t(m.status === "error" ? "list.error" : "list.stopped")}</span>
              </span>
            ) : null}
            <span className="fill" />
            {working ? (
              <span className="member-stamp">
                <StatusMark state="working" />
                {live ? <Elapsed since={run.started_at} /> : <span>{t("chat:run.preparing")}</span>}
              </span>
            ) : waiting && waiting.kind !== "boss" ? (
              <span className="member-stamp">
                <WaitedTime w={waiting} />
              </span>
            ) : null}
          </span>
        </span>
      </button>
      {waiting?.kind === "boss" && (
        <button
          type="button"
          className="member-retry"
          {...tip(waiting.card != null ? `#${waiting.card} ${waiting.what}` : t("row.openAsk"))}
          onClick={decide}
        >
          {t("row.answer")}
        </button>
      )}
      {m.status === "error" && (
        <button type="button" className="member-retry" disabled={busy} onClick={() => void act("retry")}>
          <Icon name="retry" size={13} />
          {t("common:action.retry")}
        </button>
      )}
      {working && (
        <MemberPeek
          id={peekId(groupId, m.name)}
          open={peeking}
          anchor={main}
          current={currentAction(m)}
          recent={recent}
          counts={counts}
        />
      )}
      <Reshape shape={shape} target={row} />
      {menuPos && (
        <ContextMenu
          label={t("live.actions")}
          items={contextItems}
          pos={menuPos}
          onClose={(refocus) => {
            setMenuPos(null);
            if (refocus) main.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </article>
  );
});

const peekId = (groupId: number, name: string) => `peek-${groupId}-${name}`;

/** A working member's peek: a popover beside its row, over the chat, with the whole current command and
 *  the three steps before it. Nothing in the list or the chat moves. */
function MemberPeek({
  id,
  open,
  anchor,
  current,
  recent,
  counts,
}: {
  id: string;
  open: boolean;
  anchor: RefObject<HTMLButtonElement | null>;
  current: RunAction | null;
  recent: RunAction[] | null;
  counts: ReactNode;
}) {
  const { t } = useTranslation("members");
  const pop = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = pop.current;
    const row = anchor.current;
    if (!el || !row) return;
    if (!open) {
      if (el.matches(":popover-open")) el.hidePopover();
      return;
    }
    if (!el.matches(":popover-open")) el.showPopover();
    // left of the panel (over the chat), its middle on the row's
    const r = row.getBoundingClientRect();
    const edge = row.closest(".side-dock")?.getBoundingClientRect().left ?? r.left;
    el.style.left = `${Math.max(8, edge - el.offsetWidth - 8)}px`;
    el.style.top = `${Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, r.top + r.height / 2 - el.offsetHeight / 2))}px`;
  });
  // the steps before the current one, newest first
  const earlier = (recent ?? []).slice(0, -1).slice(-3).reverse();
  return (
    <div ref={pop} id={id} className="member-peek" popover="manual" role="tooltip">
      <div className="member-peek-now">
        {current?.target ? (
          <>
            <small>{verb(current)}</small>
            <code>{current.target}</code>
          </>
        ) : (
          <ActionLine action={current} />
        )}
      </div>
      {earlier.length > 0 && (
        <div className="member-peek-steps">
          <small>{t("row.recent")}</small>
          {earlier.map((a, i) => (
            <ActionLine key={i} action={a} />
          ))}
        </div>
      )}
      {counts}
    </div>
  );
}

/** An action's verb: 运行, 编辑, 查看 … */
const verb = (a: RunAction) => i18n.t(`chat:run.action.${a.kind}`);

/** What a member waits for while idle; null otherwise. */
const waitingOf = (m: Member) => (m.status === "idle" && m.waiting) || null;

const WAIT_ICON: Record<Waiting["kind"], string> = {
  wakeup: "wake",
  card: "clock",
  process: "process",
  review: "stage-review",
  boss: "beacon",
  memory: "clock",
  place: "clock",
};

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
