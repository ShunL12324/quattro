// The members under the space: a line for each who does something: who asks the boss and who is stuck first, then who
// works, then who waits. In Headquarters that is the whole project, and those at rest are behind one line at the end. In a
// thread it is what they do there, then who has worked in it; everybody else is behind that line.
// - working: the current command and how long;
// - waiting: what for and how long (only waiting on the boss stands out, and 待你决定 opens it);
// - blocked: why, in the words of the space; idle: name and role; error: the result and 重试 (only then); stopped: the result.
// Hovering or focusing a working row shows its whole command, the steps before it and the tokens; a click or
// Enter opens the member's window; right-click or Shift+F10: mention, window, run log, stop.
import { type TFunction } from "i18next";
import { memo, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Reshape } from "../../design";
import { avatars, useForms } from "../../design/helpers";
import i18n from "../../i18n";
import { type Action as RunAction, ENGINES, errorText, type Member, type Waiting } from "../../lib/api";
import { focusComposer } from "../../lib/focus";
import { besideName, nameAndTitle, roleLabel, shownName } from "../../lib/format";
import { LONG, rough } from "../../lib/span";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { QuietLine } from "../../ui/QuietLine";
import { Since } from "../../ui/Since";
import { StatusMark } from "../../ui/Status";
import { tip } from "../../ui/tooltip";
import { useNow } from "../chat/runs";
import { useAsked } from "../members/asked";
import { floorThreads } from "../office/band/who";
import { useEngineLimited } from "../quota/limits";
import { amount, currentAction, recentSteps, tokenSum, useLiveRun, waitingText } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { personKey, stuckReader } from "../space/model";
import { projectRows, threadRows } from "./rows";

export function MemberList({ project, active }: { project: number; active: number }) {
  const { t } = useTranslation("members");
  const team = useTeam(project);
  const forms = useForms(team);
  const groups = useStore((s) => s.groups);
  const members = useStore((s) => s.members);
  const inThread = active !== project;
  const threads = useMemo(
    () => (inThread ? [active] : floorThreads(groups, project, null).map((g) => g.id)),
    [groups, project, active, inThread],
  );
  // (as the space over the list says it)
  const stuck = useStore(useMemo(() => stuckReader(threads), [threads]));
  const { busy, rest } = useMemo(() => {
    const team = members[project] ?? [];
    const seats = threads.flatMap((id) => members[id] ?? []);
    const isStuck = (m: Member) => personKey(m.group_id, m.name) in stuck;
    return inThread ? threadRows(team, seats, isStuck) : projectRows(team, seats, isStuck);
  }, [members, project, threads, inThread, stuck]);
  const [open, setOpen] = useState(false);
  return (
    <section className="team-list" aria-label={t("list.title")}>
      {busy.length > 0 && (
        <div className="team-busy">
          {busy.map((m) => (
            <MemberRow
              key={m.name}
              groupId={m.group_id}
              m={m}
              form={forms[m.name]}
              stuck={stuck[personKey(m.group_id, m.name)]}
            />
          ))}
        </div>
      )}
      {rest.length > 0 && (
        <QuietLine open={open} count={rest.length} onClick={() => setOpen(!open)}>
          {t(inThread ? "list.others" : "list.resting")}
        </QuietLine>
      )}
      {open && rest.length > 0 && (
        <div className="team-rest">
          {rest.map((m) => (
            <RestingMember key={m.name} m={m} form={forms[m.name]} />
          ))}
        </div>
      )}
    </section>
  );
}

/** Puts @name at the end of the open chat's draft and goes there. */
function mention(name: string) {
  const groupId = getState().active;
  if (groupId === null) return;
  actions.draft(groupId, (d) => {
    const sep = d.text && !/\s$/.test(d.text) ? " " : "";
    return { text: `${d.text}${sep}@${name} ` };
  });
  requestAnimationFrame(focusComposer);
}

/** What a right-click on a member offers. */
const menuOf = (t: TFunction<["members", "common", "chat"]>, name: string, groupId?: number): Action[] => [
  { id: "mention", label: t("live.mention", { name }), icon: "at", onSelect: () => mention(name) },
  { id: "profile", label: t("live.profile"), icon: "person", onSelect: () => actions.openMember(name, groupId) },
  { id: "log", label: t("live.log"), icon: "run", onSelect: () => actions.showMemberLog(name, "latest", groupId) },
];

/** Somebody at rest: the portrait and the name, in the line at the end. */
const RestingMember = memo(function RestingMember({ m, form }: { m: Member; form?: string }) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const open = useStore((s) => s.member?.name === m.name);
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
        onClick={() => actions.openMember(m.name)}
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
          items={menuOf(t, m.name)}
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

interface RowProps {
  groupId: number;
  m: Member;
  form?: string;
  /** Why they are held up, "" when nobody wrote it down; undefined when they are not. */
  stuck?: string;
}
/** (memoized: a member's step draws its own row only) */
const MemberRow = memo(function MemberRow({ groupId, m, form, stuck }: RowProps) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const api = useStore((s) => s.api)!;
  const working = m.status === "working";
  // (a blocked task comes before what they wait for: that may be for another task of theirs)
  const waiting = stuck === undefined ? waitingOf(m) : null;
  const held = stuck === undefined ? "" : heldText(m, stuck);
  const [peek, setPeek] = useState(false);
  // the earlier steps are read only while the peek is open
  const { run, recent } = useLiveRun(groupId, m, peek);
  const live = working && run !== undefined;
  const main = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  // its window is open: the row stays marked meanwhile
  const profiled = useStore((s) => s.member?.name === m.name);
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
  const open = () => actions.openMember(m.name, groupId);
  // 待你决定: the card it waits on, or the question it asked
  const asked = useAsked(groupId, m, open);
  const contextItems = menuOf(t, m.name, groupId);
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
  const now = useNow(live || !!waiting, 60_000);
  const since = live ? workedText(run.started_at, now) : waiting ? waitedText(waiting, now) : "";
  const hint = [
    nameAndTitle(m),
    !m.title && roleLabel(m),
    since,
    asked
      ? asked.text
      : waiting
        ? waiting.until
          ? waiting.what
          : waitingText(waiting)
        : held || (m.status === "stopped" ? t("list.stopped") : ""),
  ]
    .filter(Boolean)
    .join(" · ");
  // (somebody with a blocked task does not look like one at rest)
  const state = working ? "working" : waiting || (held && m.status === "idle") ? "waiting" : m.status;
  // Counts arrive in the peek only. Replaying the whole row when they arrive
  // would put a copy of the previous action over the new step's own reveal.
  const shape = `${state} ${waiting?.kind ?? (held && "stuck")}`;
  // its engine has used up its allowance: no new turns until it resets
  const limited = useEngineLimited(m.engine);
  const turnTokens = live && run.tokens ? tokenSum(run.tokens) : null;
  // the finished turns and the running one; left out when neither reported any (never a zero)
  const total = m.tokens_total == null && turnTokens === null ? null : (m.tokens_total ?? 0) + (turnTokens ?? 0);

  const counts = live && (
    <span className="member-counts">
      <span>{since}</span>
      <em aria-hidden="true">·</em>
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
      data-need={waiting?.kind === "boss" ? "ask" : held ? "stuck" : undefined}
      onPointerEnter={show}
      onPointerLeave={hide}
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
          <Avatar form={form} size="md" />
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
            ) : asked ? (
              <span className="member-why ask">
                <span className="clip">{asked.text || t("row.asks")}</span>
              </span>
            ) : waiting ? (
              <span className="member-why">
                <span className="clip">
                  {waiting.until && Date.parse(waiting.until) > now
                    ? t("time.wakes", { time: rough((Date.parse(waiting.until) - now) / 1000, true) })
                    : waitingText(waiting, true)}
                </span>
              </span>
            ) : held || m.status === "stopped" ? (
              <span className={`member-why ${held ? "alert" : "member-outcome"}`}>
                <span className="clip">{held || t("list.stopped")}</span>
              </span>
            ) : null}
            {working && (
              <span className="member-stamp" data-pulse={avatars().pulsePhase(m.name)}>
                <StatusMark state="working" />
                {/* (an older daemon says only when the turn began) */}
                {m.action?.since ? (
                  <Since at={m.action.since} from={60} long={LONG.step} />
                ) : (
                  live && <Since at={run.started_at} from={600} />
                )}
              </span>
            )}
            {/* (a question has its answer there instead) */}
            {waiting && waiting.kind !== "boss" && !(waiting.until && Date.parse(waiting.until) > now) && (
              <span className="member-stamp">
                <Since at={waiting.since} from={60} long={LONG.waits} />
              </span>
            )}
          </span>
        </span>
      </button>
      {asked && (
        <button
          type="button"
          className="member-retry"
          {...tip(waiting?.card != null ? `#${waiting.card} ${waiting.what}` : t("row.openAsk"))}
          onClick={asked.answer}
        >
          {t("row.answer")}
        </button>
      )}
      {m.status === "error" && (
        <button type="button" className="member-retry" disabled={busy} onClick={() => void act("retry")}>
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
          steps={run?.steps ?? 0}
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
  steps,
  counts,
}: {
  id: string;
  open: boolean;
  anchor: RefObject<HTMLButtonElement | null>;
  current: RunAction | null;
  recent: RunAction[] | null;
  steps: number;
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
    el.style.left = `${Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, edge - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, r.top + r.height / 2 - el.offsetHeight / 2))}px`;
  }, [open, anchor, current, recent, counts]);
  // the steps before the current one, newest first
  const earlier = recentSteps(steps, recent).slice(0, -1).slice(-3).reverse();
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
          {earlier.map((s) => (
            <ActionLine key={s.seq} action={s.action} />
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

/** "Blocked: <reason>", or "Failed: <reason>" when their turn broke off. */
function heldText(m: Member, why: string) {
  const word = i18n.t(m.status === "error" ? "members:list.error" : "app:space.blocked");
  return why ? i18n.t("app:threads.line", { who: word, text: why }) : word;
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
