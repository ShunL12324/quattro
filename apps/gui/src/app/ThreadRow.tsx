// One row in the project's thread list and its inline rename form.
import type { TFunction } from "i18next";
import { type KeyboardEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { useLastRun } from "../features/runs/format";
import { questionOf } from "../features/work/model";
import i18n from "../i18n";
import { errorText, type Group } from "../lib/api";
import { failureTitle, lostConnection } from "../lib/failed";
import { fullTime, plain, shortWhen, shownName, triesAgainText } from "../lib/format";
import { prepares } from "../lib/prepare";
import { actions, getState, lastReadOf, useStore } from "../lib/store";
import { failedOf, lastWords, type Part, retryingOf, standingOf, stateOf, threadTitle, toBossOf } from "../lib/threads";
import { anchorFromElement, isContextMenuKey } from "../ui/contextMenu";
import { Since } from "../ui/Since";
import { tip } from "../ui/tooltip";
import { stepThreadRow, THREAD_STEP_KEYS } from "./threadFocus";

type RowState = "ask" | "mention" | "failed" | "blocked" | "working" | "stopped" | "idle";

interface RowIndicator {
  state: RowState;
  /** In words where it waits for the boss or somebody is at work, else a sign that says it on hover. */
  label?: string;
  icon?: string;
}

interface ThreadDisplayInput {
  g: Group;
  /** What came of it, where the list shows it as news. */
  result: string | undefined;
  draft: string;
  count: number;
  work: Group["work"] | undefined;
  state: ReturnType<typeof stateOf> | undefined;
  standing: ReturnType<typeof standingOf> | undefined;
  toBoss: ReturnType<typeof toBossOf>;
  blocked: string | undefined;
  retrying: ReturnType<typeof retryingOf>;
  why: string;
  waitsOn: string;
  preview: string | undefined;
  t: TFunction<["app", "common"]>;
}

function rowIndicator(opts: ThreadDisplayInput): RowIndicator {
  if (opts.count > 0) return { state: "ask", label: opts.t("threads.needs") };
  if (opts.toBoss) return { state: "mention", label: opts.t("threads.needs") };
  if (opts.standing === "failed") return { state: "failed", icon: "error", label: opts.t("threads.failed") };
  if (opts.blocked) return { state: "blocked", icon: "stage-blocked", label: opts.t("space.blocked") };
  if (opts.standing === "working") {
    return { state: "working", label: opts.t("threads.people", { count: opts.g.at_work?.length || 1 }) };
  }
  if (opts.standing === "stopped" || opts.state === "stopped") {
    return { state: "stopped", icon: "pause", label: opts.t("threads.stopped") };
  }
  return { state: "idle" };
}

/** Retry time of a member, named where it is not the owner. */
function retryLine(
  retrying: NonNullable<ThreadDisplayInput["retrying"]>,
  owner: string | undefined,
  t: TFunction<["app", "common"]>,
) {
  const text = triesAgainText(retrying.at);
  return owner && retrying.name !== owner ? t("threads.line", { who: shownName(retrying.name), text }) : text;
}

function threadLine(opts: ThreadDisplayInput): string {
  const { g, result, draft, count, work, state, standing, toBoss, blocked, retrying, why, waitsOn, preview, t } = opts;
  // what the row stands where it does for comes before what the boss began to write there
  if (result) return plain(result);
  if (draft && !["ask", "mention", "failed"].includes(rowIndicator(opts).state))
    return t("threads.line", { who: t("threads.draft"), text: draft });
  if (g.closed_at) return g.result || t("threads.closed");
  if (g.draft) return t("threads.notBegun");
  if (toBoss) {
    return toBoss.who === work?.owner
      ? plain(toBoss.text)
      : t("threads.line", { who: shownName(toBoss.who), text: plain(toBoss.text) });
  }
  if (blocked) return plain(work!.blocked!);
  if (standing === "failed" || standing === "stopped" || state === "stopped") return why || t("threads.stoppedLine");
  if (waitsOn) return t("threads.waitsOn", { threads: waitsOn });
  if (!count && standing !== "working" && retrying) return retryLine(retrying, work?.owner, t);
  const note = count ? undefined : work?.note;
  return (note && plain(note.text)) || preview || "";
}

function previewText(
  g: Group,
  count: number,
  question: string | undefined,
  lead: string | undefined,
  t: TFunction<["app", "common"]>,
) {
  if (count && question) return plain(question);
  const last = g.last_line;
  if (!last) return undefined;
  if (count || last.who === lead) return lastWords(last);
  return t("threads.line", {
    who: last.who === "boss" ? t("threads.you") : shownName(last.who),
    text: lastWords(last),
  });
}

function rowKeyDown(
  e: KeyboardEvent<HTMLButtonElement>,
  onRename: () => void,
  onMenu: (pos: { x: number; y: number }, row: HTMLElement) => void,
) {
  if (e.key === "F2") {
    e.preventDefault();
    onRename();
  } else if (e.key in THREAD_STEP_KEYS) {
    e.preventDefault();
    stepThreadRow(e.currentTarget, THREAD_STEP_KEYS[e.key]);
  } else if (isContextMenuKey(e)) {
    e.preventDefault();
    onMenu(anchorFromElement(e.currentTarget), e.currentTarget);
  }
}

function ThreadRowTop({
  g,
  ended,
  indicator,
  at,
  work,
  state,
  stateWord,
}: {
  g: Group;
  ended: boolean;
  indicator: RowIndicator;
  at: string | undefined;
  work: Group["work"] | undefined;
  state: ReturnType<typeof stateOf> | undefined;
  stateWord: string | undefined;
}) {
  const { t } = useTranslation("app");
  const title = threadTitle(g);
  const sinceHint =
    at && work && stateWord && state === work.state
      ? t("threads.lastAt", { at: fullTime(at), state: stateWord, since: fullTime(work.since) })
      : at
        ? fullTime(at)
        : "";
  return (
    <span className="thread-top thread-subject">
      {ended && (
        <span className="thread-done-mark" aria-hidden="true">
          <Icon name="check" size="inline" />
        </span>
      )}
      <span className="clip fill thread-title" {...tip(title, { clipped: true })}>
        {title}
      </span>
      {indicator.icon ? (
        <span className="thread-indicator" role="img" aria-label={indicator.label} {...tip(indicator.label ?? "")}>
          <Icon name={indicator.icon} size="inline" />
        </span>
      ) : (
        indicator.label && <span className="thread-indicator">{indicator.label}</span>
      )}
      {/* the time the list is ordered by */}
      {at && !g.closed_at && !g.draft ? <Since at={at} hint={sinceHint} /> : at && <time>{shortWhen(at)}</time>}
    </span>
  );
}

function ThreadRowBottom({
  line,
  splitTip,
  count,
  unread,
}: {
  line: string;
  splitTip: string | undefined;
  count: number;
  unread: number;
}) {
  const { t } = useTranslation("app");
  const previewTip = splitTip
    ? tip(line ? `${line}\n${splitTip}` : splitTip)
    : line
      ? tip(line, { clipped: true })
      : {};
  return (
    <span className="thread-last thread-preview" aria-description={count ? t("rail.waiting", { count }) : undefined}>
      <span className="clip fill" {...previewTip}>
        {line}
      </span>
      {count > 1 && (
        <span className="thread-call" {...tip(t("rail.waiting", { count }))}>
          {count}
        </span>
      )}
      {unread > 0 && (
        <span className="thread-new" {...tip(t("rail.unread", { count: unread }))}>
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </span>
  );
}

function threadRowClass(
  part: Part,
  here: boolean,
  unread: number,
  standing: ReturnType<typeof standingOf> | undefined,
  retrying: boolean,
  menuOpen: boolean,
) {
  return [
    "nav-row group-row thread-row thread-entry",
    (part === "needs" || part === "result") && "tells",
    here && "selected chosen",
    (unread > 0 || (part === "result" && !here)) && "unread",
    standing === "idle" && !retrying && "at-rest",
    menuOpen && "menu-open",
  ]
    .filter(Boolean)
    .join(" ");
}

function failureSummary(
  standing: ReturnType<typeof standingOf> | undefined,
  reason: string | undefined,
  failed: string,
  owner: string | undefined,
  t: TFunction<["app", "common"]>,
) {
  const error =
    standing === "failed" && reason
      ? (reason
          .split("\n")
          .find((l) => l.trim())
          ?.trim() ?? "")
      : "";
  // (a helper is named, the owner is who a thread's line is about)
  return error && failed !== owner ? t("threads.line", { who: shownName(failed), text: error }) : error;
}

/** The time the list is ordered by. */
const lastAt = (g: Group) => g.closed_at ?? g.last_at ?? undefined;

/** What the boss is asked there, the latest. */
const useQuestion = (id: number, count: number) =>
  useStore((s) => {
    const asks = count ? s.asks[id] : undefined;
    const last = asks?.[asks.length - 1];
    return last && questionOf(last);
  });

/** Why it failed, by the run that did. */
function useWhy(
  g: Group,
  standing: ReturnType<typeof standingOf> | undefined,
  t: TFunction<["app", "common"]>,
): string {
  const failed = failedOf(g) ?? "";
  const run = useLastRun(g.id, { name: failed, status: "error" }, standing === "failed");
  const lost = useStore((s) => standing === "failed" && lostConnection(s, g.id, failed));
  const error = lost
    ? i18n.t("chat:notice.connectionLost")
    : run?.error
      ? failureTitle(run.engine, run.error)
      : undefined;
  return failureSummary(standing, error, failed, g.work?.owner, t);
}

const resultOf = (g: Group) => g.result ?? g.work?.reached?.text;

function activeWork(g: Group) {
  return g.closed_at || g.draft ? undefined : g.work;
}

export function ThreadRow({
  g,
  part,
  here,
  tabStop,
  menuOpen,
  lead,
  onOpen,
  onMenu,
  onRename,
}: {
  g: Group;
  /** where it stands in the list */
  part: Part;
  here: boolean;
  /** the list's one Tab stop */
  tabStop: boolean;
  /** its menu is open: the row shows which one the menu is for */
  menuOpen: boolean;
  lead?: string;
  onOpen: () => void;
  onMenu: (pos: { x: number; y: number }, row: HTMLElement) => void;
  onRename: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const unread = useStore((s) => (here ? 0 : (s.unread[g.id] ?? 0)));
  const draft = useStore((s) => (here ? "" : (s.drafts[g.id]?.text ?? "").trim()));
  // Keep the source of a split in the preview tooltip.
  const from = useStore((s) => s.groups.find((x) => x.id === g.origin?.thread));
  const count = g.closed_at ? 0 : (g.waiting ?? 0);
  const question = useQuestion(g.id, count);
  // in the open thread, as the boss found it: its row says so until they leave
  const { seen } = useStore(lastReadOf);
  // where it stands, in its owner's words
  const work = activeWork(g);
  const state = work && stateOf(g);
  const toBoss = part === "result" ? undefined : toBossOf(g, seen);
  const standing = work ? standingOf(g, seen) : undefined;
  const blocked = standing === "blocked" ? t("common:flag.blocked") : undefined;
  const why = useWhy(g, standing, t);
  const retrying = !g.closed_at && !g.draft ? retryingOf(g) : undefined;
  const waitsOn = useStore((s) =>
    state === "waits"
      ? work!.waiting_on
          .flatMap((id) => s.groups.find((x) => x.id === id) ?? [])
          .map((x) => threadTitle(x))
          .join(t("common:listSeparator"))
      : "",
  );
  const input: ThreadDisplayInput = {
    g,
    result: part === "result" ? resultOf(g) : undefined,
    draft,
    count,
    work,
    state,
    standing,
    toBoss,
    blocked,
    retrying,
    why,
    waitsOn,
    preview: previewText(g, count, question, lead, t),
    t,
  };
  const stateWord = blocked ?? (state && t(`threads.state.${toBoss ? "asks" : state}`));
  const splitTip = from?.project !== undefined ? t("threads.split", { thread: threadTitle(from) }) : undefined;
  const indicator = rowIndicator(input);
  // open beside it, a closed one says over the chat when it closed, and under it how it ended
  const nameOnly = here && !!g.closed_at;

  return (
    <button
      type="button"
      data-group={g.id}
      data-state={indicator.state}
      data-name-only={nameOnly ? "" : undefined}
      data-draft={draft && !g.closed_at ? "" : undefined}
      tabIndex={tabStop ? 0 : -1}
      className={threadRowClass(part, here, unread, standing, !!retrying, menuOpen)}
      aria-current={here ? "page" : undefined}
      {...prepares(() => g.id)}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu({ x: e.clientX, y: e.clientY }, e.currentTarget);
      }}
      onKeyDown={(e) => rowKeyDown(e, onRename, onMenu)}
    >
      <ThreadRowTop
        g={g}
        ended={!!g.closed_at || part === "result"}
        indicator={indicator}
        at={nameOnly ? undefined : lastAt(g)}
        work={work}
        state={state}
        stateWord={stateWord}
      />
      {!nameOnly && <ThreadRowBottom line={threadLine(input)} splitTip={splitTip} count={count} unread={unread} />}
    </button>
  );
}

/** `line`: the row's second line, kept under the name while it is changed in the list. */
export function RenameThread({
  g,
  line,
  className,
  onDone,
}: {
  g: Group;
  line?: string;
  className?: string;
  onDone: () => void;
}) {
  const { t } = useTranslation("app");
  const [name, setName] = useState(() => threadTitle(g));
  const left = useRef(false);
  const leave = (save: boolean) => {
    if (left.current) return;
    left.current = true;
    const title = name.trim();
    if (save && title && title !== threadTitle(g))
      void getState()
        .api?.updateGroup(g.id, { title })
        .catch((e: unknown) => actions.fail(errorText(e)));
    onDone();
  };
  return (
    <form
      className={className ? `rename ${className}` : "rename"}
      onSubmit={(e) => {
        e.preventDefault();
        leave(true);
      }}
    >
      <input
        aria-label={t("threads.name")}
        autoFocus
        maxLength={80}
        value={name}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => leave(true)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          leave(false);
        }}
      />
      {line !== undefined && <span className="clip thread-last thread-preview">{line}</span>}
    </form>
  );
}
