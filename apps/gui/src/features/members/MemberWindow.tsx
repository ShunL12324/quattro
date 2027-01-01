// A member's details in a window over whatever is shown, the same from everywhere a member is clicked:
// who it is (title, engine, model, reasoning effort) and its state, what it does now, its tasks, its runs
// with their logs, and its settings, folded.
import { type TFunction } from "i18next";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { edgeOf, figureFor } from "../../design/figures";
import { type Card, errorText, type Member, type Run, type Waiting } from "../../lib/api";
import { stageOf } from "../../lib/cards";
import { failedTasks, goToFailure, isRetrying, lostConnection, retryingCard, retryTurn } from "../../lib/failed";
import { shownName, triesAgainText } from "../../lib/format";
import { failureTitle } from "../../lib/repairs";
import { actions, EMPTY, liveKey, useStore } from "../../lib/store";
import { several, threadTitle } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { confirmAction } from "../../ui/confirmAction";
import { Dialog } from "../../ui/Dialog";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { amount, currentAction, useLiveRun, waitingText } from "../runs/format";
import { ActionLine, Usage } from "../runs/RunParts";
import { ChatLink } from "../tasks/ChatLink";
import { CardLink } from "../tasks/TaskLinks";
import { usePart } from "../tasks/usePart";
import { useAsked } from "./asked";
import { MemberConfigRows, SettingRow } from "./MemberConfig";
import { MemberRunList } from "./MemberRunList";
import { SetupLine } from "./setup";
import { useMemberRuns } from "./useMemberRuns";

const WIDTH = 640;

/** How many finished tasks are listed at first. */
const TASKS_SHOWN = 5;
/** How many open ones are listed at a time. */
const OPEN_SHOWN = 20;

export function MemberWindow({ groupId, name }: { groupId: number; name: string }) {
  const { t } = useTranslation(["members", "common", "chat", "app"]);
  const members = useStore((s) => s.members[groupId] ?? EMPTY);
  const liveRun = useStore((s) => s.liveRuns[liveKey(groupId, name)]);
  // the setup is the project's; the session and the runs are this thread's
  const threads = useStore((s) => several(s.groups, groupId));
  const m = members.find((x) => x.name === name);
  const known = useStore((s) => s.members[groupId] !== undefined);
  const forms = useForms(members);
  const asked = useAsked(groupId, m, actions.closeMember);
  const thread = useStore((s) => {
    const g = s.groups.find((x) => x.id === groupId);
    return g && several(s.groups, groupId) ? threadTitle(g) : null;
  });
  // (what is shown of it is another thread's than the open one)
  const elsewhere = useStore((s) => s.active !== groupId);
  const runState = useMemberRuns(groupId, name, m?.status);
  const current = useStore((s) =>
    m?.status === "working" ? taskOf(s.cards[groupId] ?? EMPTY, name, liveRun?.card_id) : undefined,
  );
  const [setup, setSetup] = useState(false);
  const retrying = useStore((s) => isRetrying(s, groupId, name));
  const { busyAct, resetDone, act, dismiss } = useMemberActions(groupId, name);

  const latestRun = runState.runs[0];
  // what went wrong stands once: in the head, and then not in that run's row
  const lost = useStore((s) => m?.status === "error" && lostConnection(s, groupId, m.name));
  const failureText = m && !asked && !retrying && !m.retry ? failureOf(m, groupId, latestRun) : null;

  const runList = (
    <MemberRunList
      toldRun={failureText && !lost ? latestRun.id : null}
      runs={runState.runs}
      runsRead={runState.runsRead}
      runsError={runState.runsError}
      moreRuns={runState.moreRuns}
      loadingRuns={runState.loadingRuns}
      liveRun={liveRun}
      openRun={runState.openRun}
      log={runState.log}
      earlier={runState.earlier}
      logError={runState.logError}
      loadingEarlier={runState.loadingEarlier}
      onToggleLog={runState.toggleLog}
      onLoadEarlier={() => void runState.loadEarlier()}
      onRetryLog={runState.retryLog}
      onRetryRuns={runState.retryRuns}
      onLoadOlderRuns={() => void runState.loadOlderRuns()}
    />
  );

  const label = thread === null ? t("app:header.memberProfile") : t("app:header.memberIn", { thread });
  const close = () => {
    // a setting saves as it is left (ui/Field.tsx); a window that goes away would not tell it
    const at = document.activeElement;
    if (at instanceof HTMLElement && "saves" in at.dataset) at.blur();
    actions.closeMember();
  };

  if (!m) {
    return (
      <Dialog
        title={label}
        name="member"
        width={WIDTH}
        focusField={false}
        onClose={close}
        heading={
          <div className="profile-who">
            <h2 className="clip">{shownName(name)}</h2>
            {known && <span className="profile-state">{t("page.gone")}</span>}
          </div>
        }
      >
        <div className="profile stack">{runList}</div>
      </Dialog>
    );
  }

  const lastContext =
    m.status !== "working" && latestRun?.context && latestRun.engine === m.engine && m.session_id
      ? latestRun.context
      : null;

  return (
    <Dialog
      title={label}
      name="member"
      width={WIDTH}
      focusField={false}
      onClose={close}
      heading={
        <MemberHeading
          m={m}
          form={forms[m.name]}
          retrying={retrying}
          askedText={asked?.text}
          failureText={failureText && lost ? t("chat:notice.connectionLost") : failureText}
          thread={elsewhere ? thread : null}
        />
      }
      tools={
        <MemberWindowTools
          status={m.status}
          retrying={retrying}
          waits={!!m.retry}
          asked={asked}
          busy={busyAct !== null}
          onFailure={() => {
            close();
            void goToFailure(groupId, name);
          }}
          onRetry={() => void retryTurn(groupId, name)}
        />
      }
    >
      {/* one column, from what matters now to the details: what it does, its tasks, its runs, its context;
          changing the setup stays folded at the end (#card-1095, #card-1732) */}
      <div className="profile stack">
        {m.status === "working" && (
          <CurrentRun groupId={groupId} m={m} task={current} busy={busyAct !== null} onStop={() => void act("stop")} />
        )}
        <MemberTasks groupId={groupId} name={m.name} omit={current?.id} />
        {runList}
        {lastContext && (
          <div className="spread profile-context">
            <span>{t("chat:run.usage.context")}</span>
            <span>
              {amount(lastContext.used)}
              {lastContext.size ? ` / ${amount(lastContext.size)}` : ""}
            </span>
          </div>
        )}
        <MemberSetup
          groupId={groupId}
          m={m}
          threads={threads}
          open={setup}
          busy={busyAct !== null}
          resetDone={resetDone}
          onToggle={() => setSetup(!setup)}
          onReset={() => void act("reset")}
          onDismiss={() => void dismiss()}
        />
      </div>
    </Dialog>
  );
}

/** Why a member's turn failed, when their newest run is the one that did. */
function failureOf(m: Member, groupId: number, run: Run | undefined): string | null {
  const theirs = run?.member === m.name && run.group_id === groupId && run.engine === m.engine;
  const error = run?.error?.trim();
  return m.status === "error" && run?.status === "failed" && theirs && error ? failureTitle(run.engine, error) : null;
}

function useMemberActions(groupId: number, name: string) {
  const { t } = useTranslation("members");
  const api = useStore((s) => s.api)!;
  const [busyAct, setBusyAct] = useState<"stop" | "reset" | null>(null);
  const [resetDone, setResetDone] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);

  const act = async (a: "stop" | "reset") => {
    if (busyAct) return;
    setBusyAct(a);
    try {
      await api.memberAction(groupId, name, a);
      if (a === "reset") {
        setResetDone(true);
        clearTimeout(resetTimer.current);
        resetTimer.current = window.setTimeout(() => setResetDone(false), 1400);
      }
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusyAct(null);
    }
  };

  const dismiss = async () => {
    if (
      !(await confirmAction({
        title: t("page.dismissTitle", { name: shownName(name) }),
        body: t("page.dismissBody"),
        action: t("page.dismiss"),
        danger: true,
      }))
    )
      return;
    try {
      await api.dismiss(groupId, name);
      actions.closeMember();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

  return { busyAct, resetDone, act, dismiss };
}

function statusDisplay(
  m: Member,
  waiting: Waiting | null,
  askedText: string | undefined,
  retrying: boolean,
  t: TFunction<["members", "common", "chat", "app"]>,
): { tone: string; label: string } {
  if (m.status === "working") return { tone: "doing", label: t("run.status.running") };
  if (retrying) return { tone: "doing", label: t("chat:notice.retrying") };
  if (m.status === "error" && m.retry) return { tone: "", label: triesAgainText(m.retry.at) };
  if (m.status === "error") return { tone: "bad", label: t("list.error") };
  if (m.status === "stopped") return { tone: "", label: t("list.stopped") };
  const tone = waiting?.kind === "boss" ? "warn" : "";
  if (askedText) return { tone, label: t("row.asks") };
  if (waiting) return { tone, label: waitingText(waiting) };
  return { tone, label: t("idle.plain") };
}

function MemberHeading({
  m,
  form,
  retrying,
  askedText,
  failureText,
  thread,
}: {
  m: Member;
  form?: string;
  retrying: boolean;
  askedText?: string;
  failureText?: string | null;
  thread: string | null;
}) {
  const { t } = useTranslation(["members", "common", "chat", "app"]);
  const waiting = m.status === "idle" ? (m.waiting ?? null) : null;
  const { tone, label } = statusDisplay(m, waiting, askedText, retrying, t);
  // "Failed: <reason>" in one piece, as in the member's row
  const state = failureText ? t("app:threads.line", { who: label, text: failureText }) : label;
  const ownLine = !!askedText || !!failureText;
  return (
    <div className="profile-intro" style={{ "--edge": edgeOf(form || figureFor(m.name)) } as CSSProperties}>
      <Avatar form={form} seed={m.name} size="lg" />
      <div className="profile-who">
        <div className="profile-name-row">
          <h2 className="clip">{shownName(m.name)}</h2>
          {m.is_lead && (
            <span className="profile-lead-tag">
              <Icon name="crown" size={14} />
              {t("common:role.lead")}
            </span>
          )}
        </div>
        <SetupLine m={m} />
        <span
          className={`profile-state ${failureText ? "failure-text" : "clip"}`}
          {...(failureText ? {} : tip(!ownLine && thread ? `${label} · ${thread}` : label, { clipped: true }))}
        >
          <span className={`state-word ${tone}`}>{state}</span>
          {!ownLine && thread ? ` · ${thread}` : null}
        </span>
        {askedText && <p className="profile-detail text">{askedText}</p>}
        {ownLine && thread && (
          <span className="profile-thread clip" {...tip(thread, { clipped: true })}>
            {thread}
          </span>
        )}
      </div>
    </div>
  );
}

/** The answer and the retry of a failure are in the chat and in Decisions: from here a link leads there. */
function MemberWindowTools({
  status,
  retrying,
  waits,
  asked,
  busy,
  onFailure,
  onRetry,
}: {
  status: Member["status"];
  retrying: boolean;
  /** Quattro tries again by itself. */
  waits: boolean;
  asked: { answer: () => void } | null;
  busy: boolean;
  onFailure: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  if (asked) {
    return (
      <ChatLink tone="warn" onClick={asked.answer}>
        {t("seeQuestion")}
      </ChatLink>
    );
  }
  if (retrying) return null;
  if (status === "error") {
    return (
      <ChatLink tone={waits ? "" : "bad"} onClick={onFailure}>
        {t("seeFailure")}
      </ChatLink>
    );
  }
  // (a stopped turn is no failure: the chat has no Retry for it)
  if (status === "stopped") {
    return (
      <button type="button" className="btn mini" disabled={busy} onClick={onRetry}>
        <Icon name="retry" size={14} />
        {t("common:action.retry")}
      </button>
    );
  }
  return null;
}

function MemberSetup({
  groupId,
  m,
  threads,
  open,
  busy,
  resetDone,
  onToggle,
  onReset,
  onDismiss,
}: {
  groupId: number;
  m: Member;
  threads: boolean;
  open: boolean;
  busy: boolean;
  resetDone: boolean;
  onToggle: () => void;
  onReset: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation("members");
  return (
    <section className="panel-card stack profile-setup">
      <button type="button" className="profile-setup-head" aria-expanded={open} onClick={onToggle}>
        <Icon name="gear" size={14} />
        <h2>{t("page.settings")}</h2>
        {threads && <small className="clip">{t("page.settingsShared")}</small>}
        <span className="fill" />
        <Icon name="chevron-down" size={14} />
      </button>
      <Unfold open={open}>
        <div className="stack profile-setup-rows">
          <MemberConfigRows groupId={groupId} m={m} />
          <SettingRow inline k={t("page.session")} d={threads ? t("page.sessionHelpThread") : t("page.sessionHelp")}>
            <button type="button" className="btn mini session-reset" disabled={busy} onClick={onReset}>
              <Icon name={resetDone ? "check" : "retry"} size={14} />
              {resetDone ? t("page.newSessionDone") : t("page.newSession")}
            </button>
          </SettingRow>
          {!m.is_lead && (
            <div className="profile-end">
              <button type="button" className="btn mini ghost profile-dismiss" onClick={onDismiss}>
                <Icon name="leave" size={15} />
                {t("page.dismiss")}
              </button>
            </div>
          )}
        </div>
      </Unfold>
    </section>
  );
}

/** The task a turn is on: the one it was started for, else the only one its member has in progress. */
function taskOf(cards: Card[], name: string, started?: number | null): Card | undefined {
  const named = started != null && cards.find((c) => c.id === started);
  if (named) return named;
  const doing = cards.filter((c) => c.assignee === name && c.status === "doing" && !c.children?.length);
  return doing.length === 1 ? doing[0] : undefined;
}

/** What the member has on its desk in this thread, and what it finished (newest first). `omit`: the task
 *  already shown with the current turn. */
function MemberTasks({ groupId, name, omit }: { groupId: number; name: string; omit?: number }) {
  const { t } = useTranslation(["members", "common"]);
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY);
  // primitives only: failedTasks creates new objects on every call
  const failedCard = useStore((s) => failedTasks(s, groupId).find((f) => f.member === name)?.card);
  const autoRetryAt = useStore((s) => failedTasks(s, groupId).find((f) => f.member === name)?.retry?.at);
  const retrying = useStore((s) => retryingCard(s, groupId, name));
  const [all, setAll] = useState(false);
  // (a task with subtasks is done through them)
  const mine = cards.filter((c) => c.assignee === name && c.id !== omit && !c.children?.length);
  const open = mine
    .filter((c) => c.status !== "done")
    .sort((a, b) => Number(b.status === "doing") - Number(a.status === "doing"));
  const done = mine.filter((c) => stageOf(c) === "done").sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const [openShown, openMore] = usePart(open, OPEN_SHOWN);
  if (!open.length && !done.length) return null;
  return (
    <section className="panel-card stack">
      {open.length > 0 && (
        <>
          <h2>{t("page.tasks")}</h2>
          <div className="task-links">
            {openShown.map((c) => (
              <CardLink
                key={c.id}
                id={c.id}
                card={c}
                failed={failedCard === c.id && !autoRetryAt}
                autoRetry={failedCard === c.id ? autoRetryAt : undefined}
                retrying={c.id === retrying}
              />
            ))}
          </div>
          {openMore}
        </>
      )}
      {done.length > 0 && (
        <>
          <div className="spread">
            <h2>{t("page.finished")}</h2>
            <small>{done.length}</small>
          </div>
          <div className="task-links">
            {(all ? done : done.slice(0, TASKS_SHOWN)).map((c) => (
              <CardLink key={c.id} id={c.id} card={c} />
            ))}
          </div>
          {done.length > TASKS_SHOWN && (
            <button type="button" className="btn mini ghost runs-more" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? t("common:action.collapse") : t("list.away", { count: done.length - TASKS_SHOWN })}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** The turn the member is on: its task and the present step; earlier steps, changed files and usage figures
 *  are folded under them (its log is the first of the recent runs). */
function CurrentRun({
  groupId,
  m,
  task,
  busy,
  onStop,
}: {
  groupId: number;
  m: Member;
  task?: Card;
  busy: boolean;
  onStop: () => void;
}) {
  const { t } = useTranslation("members");
  const { run, recent } = useLiveRun(groupId, m, true);
  const fallback = currentAction(m);
  return (
    <section className="panel-card stack">
      <div className="spread wrap">
        <h2>{t("page.current")}</h2>
        <span className="fill" />
        <button type="button" className="btn mini" disabled={busy} onClick={onStop}>
          {t("live.stop")}
        </button>
      </div>
      {task && (
        <div className="task-links">
          <CardLink id={task.id} card={task} />
        </div>
      )}
      {run ? <Usage run={run} recent={recent} fallbackAction={fallback} /> : <ActionLine action={fallback} />}
    </section>
  );
}
