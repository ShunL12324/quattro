// Active member row and hover peek popover for MemberList: live command, waiting/blocked reason,
// context menu, the link to a question or failure in the chat, and popover with recent steps and turn/total token counts.
import { type TFunction } from "i18next";
import { memo, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Reshape } from "../../design";
import { avatars } from "../../design/helpers";
import i18n from "../../i18n";
import { type Action as RunAction, engineFacts, errorText, type Member, type Run, type Waiting } from "../../lib/api";
import { goToFailure, isRetrying } from "../../lib/failed";
import { repairTitle } from "../../lib/failed";
import { besideName, nameAndTitle, roleLabel, shownName, triesAgainText } from "../../lib/format";
import { LONG, rough } from "../../lib/span";
import { actions, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { Since } from "../../ui/Since";
import { StatusMark } from "../../ui/Status";
import { tip } from "../../ui/tooltip";
import { useNow } from "../chat/runs";
import { useAsked } from "../members/asked";
import { useEngineLimited } from "../quota/limits";
import { amount, currentAction, recentSteps, tokenSum, useLiveRun, waitingText } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { ChatLink } from "../work/ChatLink";

/** How long a hover rests on a working row before its peek opens (a pass over the list opens none). */
const PEEK_DELAY = 300;
/** What is left free around a peek, and the width it needs to stand beside the list. */
const PEEK_GAP = 8;
const PEEK_MIN = 280;

interface RowProps {
  groupId: number;
  m: Member;
  form?: string;
  /** Why they are held up, "" when nobody wrote it down; undefined when they are not. */
  stuck?: string;
  baseMenu: (t: TFunction<["members", "common", "chat"]>, name: string, groupId?: number) => Action[];
}

function rowFlags(m: Member, retrying: boolean, stuck: string | undefined) {
  const autoRetry = m.status === "error" && !retrying ? (m.retry ?? null) : null;
  // (a blocked task comes before what they wait for: that may be for another task of theirs)
  const waiting = !retrying && !autoRetry && stuck === undefined ? waitingOf(m) : null;
  const held = retrying || autoRetry || stuck === undefined ? "" : heldText(m, stuck);
  return { autoRetry, waiting, held };
}

function rowShape(state: string, retrying: boolean, autoRetry: boolean, waiting: Waiting | null, held: string) {
  const tag = retrying ? "retrying" : autoRetry ? "auto-retry" : (waiting?.kind ?? (held && "stuck"));
  return `${state} ${tag}`;
}

/** (memoized: a member's step draws its own row only) */
export const MemberRow = memo(function MemberRow({ groupId, m, form, stuck, baseMenu }: RowProps) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const api = useStore((s) => s.api)!;
  const working = m.status === "working";
  const retrying = useStore((s) => isRetrying(s, groupId, m.name));
  const { autoRetry, waiting, held } = rowFlags(m, retrying, stuck);
  const { peek, peeking, show, hide, showImmediate } = useHoverPeek(working);
  // the earlier steps are read only while the peek is open
  const { run, recent } = useLiveRun(groupId, m, peek);
  const live = working && run !== undefined;
  const main = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  // its window is open: the row stays marked meanwhile
  const profiled = useStore((s) => s.member?.name === m.name);

  const stop = async () => {
    setBusy(true);
    try {
      await api.memberAction(groupId, m.name, "stop");
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const open = () => actions.openMember(m.name, groupId);
  // 待你决定: the card it waits on, or the question it asked
  const asked = useAsked(groupId, m, open);
  const failed =
    m.status === "error" && !retrying && !autoRetry && !asked
      ? { name: m.name, words: (stuck && repairTitle(m.engine, stuck)) || held || t("list.error") }
      : null;
  const contextItems = rowMenuItems(baseMenu(t, m.name, groupId), working, busy, t, () => void stop());

  const now = useNow(live || !!waiting, 60_000);
  const since = live ? workedText(run.started_at, now) : waiting ? waitedText(waiting, now) : "";
  const hint = buildRowHint({ m, since, retrying, autoRetry, askedText: asked?.text, waiting, held, t });
  const state = rowState(m, working, retrying, !!autoRetry, waiting, held);
  // Counts arrive in the peek only. Replaying the whole row when they arrive
  // would put a copy of the previous action over the new step's own reveal.
  const shape = rowShape(state, retrying, !!autoRetry, waiting, held);
  // its engine has used up its allowance: no new turns until it resets
  const limited = useEngineLimited(m.engine);

  return (
    <article
      ref={row}
      className={`member ${state}`}
      aria-current={profiled ? "true" : undefined}
      data-status={live ? "live" : m.status}
      data-who={m.name}
      data-need={asked ? "ask" : rowNeed(waiting, held)}
      onPointerEnter={show}
      onPointerLeave={hide}
      onContextMenu={(e) => {
        e.preventDefault();
        hide();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
    >
      <MemberSummaryButton
        buttonRef={main}
        groupId={groupId}
        m={m}
        form={form}
        working={working}
        retrying={retrying}
        autoRetry={autoRetry}
        limited={limited}
        liveRun={live ? run : undefined}
        asked={asked}
        waiting={waiting}
        held={failed ? "" : held}
        hint={hint}
        now={now}
        peeking={peeking}
        onOpen={open}
        onShowPeek={showImmediate}
        onHidePeek={hide}
        onOpenMenu={setMenuPos}
      />
      <MemberRowLink groupId={groupId} asked={asked} failed={failed} />
      {working && (
        <MemberPeek
          id={peekId(groupId, m.name)}
          open={peeking}
          anchor={main}
          current={currentAction(m)}
          recent={recent}
          steps={run?.steps ?? 0}
          counts={live ? <MemberCounts since={since} run={run} memberTokensTotal={m.tokens_total} /> : false}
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

/** Where the question or the failure is answered: the link says what it is, so the row does not say it again. */
function MemberRowLink({
  groupId,
  asked,
  failed,
}: {
  groupId: number;
  asked: { text: string; answer: () => void } | null;
  failed: { name: string; words: string } | null;
}) {
  const { t } = useTranslation("tasks");
  if (!asked && !failed) return null;
  return (
    <span className="member-act">
      {asked ? (
        <ChatLink tone="warn" hint={asked.text || undefined} onClick={asked.answer}>
          {t("questionInChat")}
        </ChatLink>
      ) : (
        <ChatLink tone="bad" hint={t("seeFailure")} onClick={() => void goToFailure(groupId, failed!.name)}>
          {failed!.words}
        </ChatLink>
      )}
    </span>
  );
}

function useHoverPeek(working: boolean) {
  const [peek, setPeek] = useState(false);
  const timer = useRef(0);
  const show = () => {
    window.clearTimeout(timer.current);
    if (working) timer.current = window.setTimeout(() => setPeek(true), PEEK_DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setPeek(false);
  };
  const showImmediate = () => {
    if (working) setPeek(true);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { peek, peeking: peek && working, show, hide, showImmediate };
}

function rowNeed(waiting: Waiting | null, held: string): "ask" | "stuck" | undefined {
  if (waiting?.kind === "boss") return "ask";
  if (held) return "stuck";
  return undefined;
}

function MemberSummaryButton({
  buttonRef,
  groupId,
  m,
  form,
  working,
  retrying,
  autoRetry,
  limited,
  liveRun,
  asked,
  waiting,
  held,
  hint,
  now,
  peeking,
  onOpen,
  onShowPeek,
  onHidePeek,
  onOpenMenu,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  groupId: number;
  m: Member;
  form?: string;
  working: boolean;
  retrying: boolean;
  autoRetry: Member["retry"] | null;
  limited: boolean;
  liveRun?: Run;
  asked: { text: string } | null;
  waiting: Waiting | null;
  held: string;
  hint: string;
  now: number;
  peeking: boolean;
  onOpen: () => void;
  onShowPeek: () => void;
  onHidePeek: () => void;
  onOpenMenu: (pos: { x: number; y: number }) => void;
}) {
  const { t } = useTranslation("members");
  const role = besideName(m);
  return (
    <button
      ref={buttonRef}
      type="button"
      className="member-summary"
      onClick={onOpen}
      onFocus={onShowPeek}
      onBlur={onHidePeek}
      onKeyDown={(e) => {
        if (e.key === "Escape" && peeking) {
          e.preventDefault();
          onHidePeek();
          return;
        }
        if (!isContextMenuKey(e)) return;
        e.preventDefault();
        onHidePeek();
        onOpenMenu(anchorFromElement(e.currentTarget));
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
              {...tip(t("row.limitedTip", { engine: engineFacts(m.engine).name }))}
            >
              {t("row.limited")}
            </span>
          )}
          {role && <small className="member-role clip">{role}</small>}
          <MemberStatusCopy
            m={m}
            working={working}
            retrying={retrying}
            autoRetry={autoRetry}
            asked={asked}
            waiting={waiting}
            held={held}
            now={now}
          />
          <MemberStamp m={m} working={working} liveRun={liveRun} waiting={waiting} now={now} />
        </span>
      </span>
    </button>
  );
}

function rowMenuItems(
  items: Action[],
  working: boolean,
  busy: boolean,
  t: TFunction<["members", "common", "chat"]>,
  onStop: () => void,
): Action[] {
  if (!working) return items;
  return [
    ...items,
    {
      id: "stop",
      label: t("live.stop"),
      icon: "stop",
      separatorBefore: true,
      destructive: true,
      disabled: busy,
      onSelect: onStop,
    },
  ];
}

function rowState(
  m: Member,
  working: boolean,
  retrying: boolean,
  autoRetry: boolean,
  waiting: Waiting | null,
  held: string,
): string {
  // (somebody with a blocked task does not look like one at rest)
  if (working) return "working";
  if (retrying || autoRetry || waiting || (held && m.status === "idle")) return "waiting";
  return m.status;
}

function buildRowHint({
  m,
  since,
  retrying,
  autoRetry,
  askedText,
  waiting,
  held,
  t,
}: {
  m: Member;
  since: string;
  retrying: boolean;
  autoRetry: Member["retry"] | null;
  askedText?: string;
  waiting: Waiting | null;
  held: string;
  t: TFunction<["members", "common", "chat"]>;
}): string {
  let detail = "";
  if (retrying) detail = t("chat:notice.retrying");
  else if (autoRetry) detail = triesAgainText(autoRetry.at);
  else if (askedText !== undefined) detail = askedText;
  else if (waiting) detail = waiting.until ? waiting.what : waitingText(waiting);
  else if (held) detail = held;
  else if (m.status === "stopped") detail = t("list.stopped");
  return [nameAndTitle(m), !m.title && roleLabel(m), since, detail].filter(Boolean).join(" · ");
}

function MemberStatusCopy({
  m,
  working,
  retrying,
  autoRetry,
  asked,
  waiting,
  held,
  now,
}: {
  m: Member;
  working: boolean;
  retrying: boolean;
  autoRetry: Member["retry"] | null;
  asked: { text: string } | null;
  waiting: Waiting | null;
  held: string;
  now: number;
}) {
  const { t } = useTranslation(["members", "chat"]);
  if (working) {
    return (
      <span className="member-doing">
        <ActionLine action={currentAction(m)} live />
      </span>
    );
  }
  if (retrying) {
    return (
      <span className="member-why retrying">
        <span className="clip">{t("chat:notice.retrying")}</span>
      </span>
    );
  }
  if (autoRetry) {
    return (
      <span className="member-why">
        <span className="clip">{triesAgainText(autoRetry.at)}</span>
      </span>
    );
  }
  if (asked) return null;
  if (waiting) {
    return (
      <span className="member-why">
        <span className="clip">{waitingText(waiting, true, now)}</span>
      </span>
    );
  }
  if (held || m.status === "stopped") {
    return (
      <span className={`member-why ${held ? "alert" : "member-outcome"}`}>
        <span className="clip">{held || t("list.stopped")}</span>
      </span>
    );
  }
  return null;
}

function MemberStamp({
  m,
  working,
  liveRun,
  waiting,
  now,
}: {
  m: Member;
  working: boolean;
  liveRun?: Run;
  waiting: Waiting | null;
  now: number;
}) {
  const hasFutureWake = !!(waiting?.until && Date.parse(waiting.until) > now);
  return (
    <>
      {working && (
        <span className="member-stamp" data-pulse={avatars().pulsePhase(m.name)}>
          <StatusMark state="working" />
          {/* (an older daemon says only when the turn began) */}
          {m.action?.since ? (
            <Since at={m.action.since} from={60} long={LONG.step} />
          ) : (
            liveRun && <Since at={liveRun.started_at} from={600} />
          )}
        </span>
      )}
      {/* (a question has its link there instead) */}
      {waiting && waiting.kind !== "boss" && !hasFutureWake && (
        <span className="member-stamp">
          <Since at={waiting.since} from={60} long={LONG.waits} />
        </span>
      )}
    </>
  );
}

function MemberCounts({
  since,
  run,
  memberTokensTotal,
}: {
  since: string;
  run: Run;
  memberTokensTotal?: number | null;
}) {
  const { t } = useTranslation(["members", "chat"]);
  const turnTokens = run.tokens ? tokenSum(run.tokens) : null;
  // the finished turns and the running one; left out when neither reported any (never a zero)
  const total = memberTokensTotal == null && turnTokens === null ? null : (memberTokensTotal ?? 0) + (turnTokens ?? 0);
  return (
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
}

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
    // left of the window, its middle on the row's; where that leaves too little room, under the row or over it
    const r = row.getBoundingClientRect();
    const room = r.left - 2 * PEEK_GAP;
    const beside = room >= PEEK_MIN;
    el.style.maxWidth = beside ? `${room}px` : "";
    const below = r.bottom + PEEK_GAP + el.offsetHeight <= window.innerHeight;
    const top = beside
      ? r.top + r.height / 2 - el.offsetHeight / 2
      : below
        ? r.bottom
        : Math.max(0, r.top - el.offsetHeight);
    el.style.left = `${beside ? r.left - el.offsetWidth - PEEK_GAP : r.left}px`;
    el.style.top = `${beside ? Math.max(PEEK_GAP, Math.min(window.innerHeight - el.offsetHeight - PEEK_GAP, top)) : top}px`;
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
