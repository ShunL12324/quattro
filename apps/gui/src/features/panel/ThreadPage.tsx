// The new look's side panel in a thread (#card-1197, design/explore/final): one page without tabs. How it stands,
// what it is for, who answers for it; then its steps and the files they change. A step, a file and a question open
// in the place of the chat. What the daemon does not say is left out.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { errorText, type Group, sibling } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { runError, shortWhen, shownName } from "../../lib/format";
import { rough } from "../../lib/span";
import { actions, EMPTY, groupChanges, useStore, useTeam } from "../../lib/store";
import { failedOf, mainOf, type Standing, standingOf, stateOf, threadTitle, toBossOf } from "../../lib/threads";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { DiffReader, FileCounts } from "../changes/DiffReader";
import { type OpenDiff, statusLetter } from "../changes/files";
import { currentAction, useLastRun } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { Brief } from "./Brief";
import { type ChangedFile, diffOf, stepFiles, threadFiles, totals } from "./changedFiles";
import { stepsOf } from "./folds";
import { Fold, type Mark, Part, Ring, Sep } from "./parts";
import { Checks, DoneSteps, OpenSteps } from "./Steps";
import { useFacts } from "./useFacts";
import { type Loaded, useLoadedDetail } from "./useLoadedDetail";

/** Files listed before the rest folds. */
const FILES = 6;

type State = Standing | "rest";
const MARKS: Record<State, Mark> = {
  asks: "asks",
  failed: "failed",
  working: "works",
  waits: "waits",
  stopped: "waits",
  quiet: "asks",
  idle: "next",
  rest: "next",
  done: "done",
};

export function ThreadPage({ group: g }: { group: Group }) {
  const { t } = useTranslation(["panel", "common"]);
  const groupId = g.id;
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY);
  const decision = useStore((s) => s.asks[groupId]?.[0]?.id);
  const seen = useStore((s) => s.seen);
  const members = useTeam(groupId);
  const forms = useForms(members);
  const facts = useFacts(groupId, cards);
  const changes = useThreadChanges(groupId);
  const owner = g.work?.owner ?? "";

  const steps = stepsOf(cards);
  const done = steps.filter((c) => c.status === "done").length;
  const how = standingOf(g, seen);
  const state: State = how === "idle" && (done || g.last_at) ? "rest" : how;
  // (what the boss is asked: a decision, or a message that names them, until they have read it)
  const ask = state === "asks" ? decision : toBossOf(g, seen)?.message;
  // (where nobody goes on, it waits for a word of the boss, as in the list)
  const word = t(`thread.state.${state === "quiet" ? "asks" : state}`);
  const proofs = useMemo(() => {
    const own = new Set(cards.map((c) => c.id));
    return (facts ?? []).filter((p) => own.has(p.card));
  }, [facts, cards]);
  const roots = changes?.roots;
  const files = useMemo(() => (roots ? threadFiles(roots, proofs, groupId, groupId) : []), [roots, proofs, groupId]);
  const { row, reader } = useDiffs(groupId, files);
  const filesOf = (card: number) =>
    stepFiles(
      roots ?? [],
      proofs.find((p) => p.card === card),
      groupId,
      card,
    );

  return (
    <>
      <div className="rp-top">
        <Ring mark={MARKS[state]} />
        {ask !== undefined ? (
          <button type="button" className="rp-state-ask" onClick={() => void goTo(groupId, ask)}>
            <b>{word}</b>
          </button>
        ) : (
          <b>{word}</b>
        )}
        <span className="rp-count">
          {g.closed_at ? (
            <>
              {shortWhen(g.closed_at)}
              <Sep />
              {t("thread.took", {
                time: rough(Math.max(60, (Date.parse(g.closed_at) - Date.parse(g.created_at)) / 1000)),
              })}
            </>
          ) : (
            steps.length > 0 && t("thread.steps", { done, total: steps.length })
          )}
        </span>
      </div>
      <Brief group={g} />
      <Owner group={g} forms={forms} />
      {state === "failed" && <Failed group={g} name={failedOf(g)!} />}
      {state === "done" && proofs.some((p) => p.checks.length > 0) && (
        <Part name="proof" label={t("thread.checks")}>
          <Checks className="rp-checks" proofs={proofs} />
        </Part>
      )}
      {state !== "done" && <OpenSteps groupId={groupId} cards={cards} forms={forms} filesOf={filesOf} fileRow={row} />}
      {state === "done" && <Changes groupId={groupId} files={files} row={row} />}
      <DoneSteps groupId={groupId} cards={cards} forms={forms} proofs={facts} filesOf={filesOf} fileRow={row} />
      {state !== "done" && <Changes groupId={groupId} files={files} row={row} />}
      {!steps.length && state !== "done" && state !== "failed" && (
        <p className="rp-quiet">
          {owner && state !== "idle" ? t("thread.noSteps", { name: shownName(owner) }) : t("thread.noStepsIdle")}
        </p>
      )}
      {reader}
    </>
  );
}

/** The project's changes, read again when the thread is opened; undefined where the daemon does not say whose they
 *  are. */
function useThreadChanges(groupId: number) {
  const project = useStore((s) => mainOf(s.groups, groupId));
  const changes = useStore((s) => groupChanges(s, project));
  useEffect(() => actions.readChanges(groupId), [groupId]);
  return changes?.placed ? changes : undefined;
}

/** The file open in each thread: there again when the boss comes back to it. */
const openFiles = new Map<number, Loaded<OpenDiff, string> | null>();

/** The rows of the changed files, and the diff that is open. */
function useDiffs(groupId: number, files: ChangedFile[]) {
  const { t } = useTranslation(["panel", "common"]);
  const api = useStore((s) => s.api)!;
  const project = useStore((s) => mainOf(s.groups, groupId));
  const groups = useStore((s) => s.groups);
  const [kept] = useState(() => openFiles.get(groupId));
  const detail = useLoadedDetail((o: OpenDiff) => o.load(), kept);
  const { asked, shown, show } = detail;
  useEffect(() => void openFiles.set(groupId, shown), [groupId, shown]);

  const at = files.findIndex((f) => f.path === (asked ?? shown?.item)?.key);
  const go = (i: number) => (files[i]?.from.length ? () => show(diffOf(api, project, files[i])) : undefined);
  const row = (f: ChangedFile): ReactNode => {
    const cut = f.path.lastIndexOf("/");
    const also = f.also.flatMap((id) => groups.find((x) => x.id === id) ?? []).map(threadTitle);
    const letter = f.status && statusLetter(f.status);
    return (
      <button
        key={f.path}
        type="button"
        className="rp-file"
        aria-current={asked?.key === f.path ? "page" : undefined}
        disabled={!f.from.length}
        {...tip(f.path)}
        onClick={() => show(diffOf(api, project, f))}
      >
        <span className="change-status" data-kind={letter}>
          {letter}
        </span>
        <span className="rp-filename">
          <b>{f.path.slice(cut + 1)}</b>
          <span>{f.path.slice(0, Math.max(0, cut))}</span>
        </span>
        {also.length > 0 && (
          <span className="rp-also" {...tip(t("thread.also", { threads: also.join(t("common:listSeparator")) }))}>
            <Icon name="branch" size={14} />
          </span>
        )}
        <FileCounts status={f.status ?? "M"} added={f.added} removed={f.removed} />
      </button>
    );
  };
  const reader = shown && (
    <DiffReader
      groupId={project}
      back={t("thread.changes")}
      detail={detail}
      step={at < 0 ? undefined : { at: at + 1, of: files.length, prev: go(at - 1), next: go(at + 1) }}
    />
  );
  return { row, reader };
}

function Changes({
  groupId,
  files,
  row,
}: {
  groupId: number;
  files: ChangedFile[];
  row: (f: ChangedFile) => ReactNode;
}) {
  const { t } = useTranslation("panel");
  if (!files.length) return null;
  const { added, removed } = totals(files);
  return (
    <Part
      name="changes"
      label={t("thread.changes")}
      count={t("thread.files", { count: files.length })}
      tail={
        <span className="change-counts">
          {added > 0 && <small className="chg-add">+{added}</small>}
          {removed > 0 && <small className="chg-del">−{removed}</small>}
        </span>
      }
    >
      {files.slice(0, FILES).map(row)}
      {files.length > FILES && (
        <Fold id={`${groupId}/files`} label={t("thread.moreFiles", { count: files.length - FILES })}>
          {files.slice(FILES).map(row)}
        </Fold>
      )}
    </Part>
  );
}

/** Who answers for it, and what they do now; a click changes who. */
function Owner({ group: g, forms }: { group: Group; forms: Record<string, string> }) {
  const { t } = useTranslation(["panel", "common"]);
  const api = useStore((s) => s.api)!;
  const groups = useStore((s) => s.groups);
  const members = useTeam(g.id);
  const name = g.work?.owner ?? "";
  const member = useStore((s) => s.members[g.id]?.find((m) => m.name === name));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const waits = stateOf(g) === "waits" ? (g.work?.waiting_on ?? []) : [];
  const titles = waits.flatMap((id) => groups.find((x) => x.id === sibling(g.id, id)) ?? []).map(threadTitle);
  const items: Action[] = members.map((m) => ({
    id: m.name,
    label: shownName(m.name),
    meta: m.title || undefined,
    leading: <Avatar form={forms[m.name]} seed={`${g.id}:${m.name}`} size="sm" />,
    selected: m.name === name,
    onSelect: () => {
      if (m.name !== name)
        void api.updateWork(g.id, { owner: m.name }).catch((e: unknown) => actions.fail(errorText(e)));
    },
  }));
  const who = name ? (
    <>
      <Avatar form={forms[name]} seed={`${g.id}:${name}`} size="sm" />
      <b>{shownName(name)}</b>
      <span>{t("thread.owner")}</span>
    </>
  ) : (
    <span>{t("thread.noOwner")}</span>
  );
  if (g.closed_at) return <div className="rp-owner">{who}</div>;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="rp-owner"
        aria-haspopup="menu"
        {...tip(t("thread.changeOwner"))}
        onClick={(e) => setMenu(anchorFromElement(e.currentTarget))}
      >
        {who}
        {(titles.length > 0 || member?.status === "working") && (
          <span className="rp-end">
            {titles.length ? (
              t("thread.waitsOn", { what: titles.join(t("common:listSeparator")) })
            ) : (
              <ActionLine action={currentAction(member!)} live />
            )}
          </span>
        )}
      </button>
      {menu && (
        <ContextMenu
          label={t("thread.changeOwner")}
          items={items}
          pos={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) button.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

/** The turn of its owner, or of a helper with a step there, ended in an error: why, and the way on. */
function Failed({ group: { id: groupId, work }, name }: { group: Group; name: string }) {
  const { t } = useTranslation(["panel", "app"]);
  const api = useStore((s) => s.api)!;
  const member = useStore((s) => s.members[groupId]?.find((m) => m.name === name));
  const [busy, setBusy] = useState(false);
  const run = useLastRun(groupId, member ?? { name, status: "error" }, true);
  const again = () => {
    setBusy(true);
    void api
      .memberAction(groupId, name, "retry")
      .catch((e: unknown) => actions.fail(errorText(e)))
      .finally(() => setBusy(false));
  };
  // (a helper is named even where nothing says why, for "Try again" is theirs)
  const helper = name !== work?.owner;
  const why = run?.error ? runError(run.error) : helper && run !== undefined ? t("thread.state.failed") : "";
  return (
    <div className="rp-ask rp-failed">
      {why && <p>{helper ? t("app:threads.line", { who: shownName(name), text: why }) : why}</p>}
      <div className="rp-ask-foot">
        <button type="button" className="btn mini" disabled={busy} onClick={again}>
          {t("thread.again")}
        </button>
      </div>
    </div>
  );
}
