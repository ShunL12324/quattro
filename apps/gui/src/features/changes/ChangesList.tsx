// What changed: read-only view of every repository and worktree under the project's directory, in a thread first of
// those made for its tasks. The list stands on the left, the open change on the right. First the ones being worked on, a
// row each that opens to its files (M/A/D/R/U), its unmerged commits and the recent ones; those that only wait to be
// merged are behind one line. No human git actions.
import type { TFunction } from "i18next";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import i18n from "../../i18n";
import { type Api, type Card, type ChangeRoot, type Commit, errorText, inTauri, isRemote } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { branchWebUrl, webHostName } from "../../lib/gitWeb";
import { isMac } from "../../lib/platform";
import { openExternalUrl, reveal } from "../../lib/reveal";
import { actions, EMPTY, groupChanges, type Teammate, useStore, useTeam } from "../../lib/store";
import { mainOf } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { Pane } from "../../ui/Pane";
import { PaneState } from "../../ui/PaneState";
import { PlaceColumns } from "../../ui/PlaceWindow";
import { QuietLine } from "../../ui/QuietLine";
import { type Step } from "../../ui/Reader";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { useLoadedDetail } from "../../ui/useLoadedDetail";
import { DiffReader, FileCounts } from "./DiffReader";
import {
  aheadCount,
  filesOf,
  indexProjectCards,
  joinPath,
  type OpenDiff,
  partitionChanges,
  splitPath,
  statusLetter,
  statusOf,
} from "./files";

type ChangeFile = ChangeRoot["files"][number];

interface RowMenuState {
  items: Action[];
  pos: { x: number; y: number };
  returnEl: HTMLButtonElement | null;
}

/** When a commit was made, in the app's language (git's English when the daemon predates committed_at). */
const ago = (c: Commit) => (c.committed_at && timeAgo(c.committed_at)) || c.when;

function fileDiffOf(r: ChangeRoot, f: ChangeFile, groupId: number, api: Api): OpenDiff {
  const { name, dir } = splitPath(f.path);
  const open = r.files.some((x) => x.path === f.path);
  return {
    key: `${r.path}:file:${f.status}:${f.path}`,
    oneFile: true,
    title: () => name,
    sub: () =>
      [dir, r.branch || r.name, statusLetter(f.status) === "U" && i18n.t("changes:mergeStatus.conflict")]
        .concat(open ? i18n.t("changes:notCommitted") : false)
        .filter(Boolean)
        .join(" · "),
    load: () => api.diff(groupId, r.path, r.changed ? "changed" : "working", f.path),
    reveal: f.status !== "D" ? joinPath(r.path, f.path) : undefined,
  };
}

function aheadDiffOf(r: ChangeRoot, groupId: number, api: Api): OpenDiff {
  return {
    key: `${r.path}:ahead`,
    title: () => aheadCount(r, "ahead"),
    sub: () => r.branch || r.name,
    commits: r.ahead,
    load: () => api.diff(groupId, r.path, "ahead"),
  };
}

function commitDiffOf(r: ChangeRoot, c: Commit, groupId: number, api: Api): OpenDiff {
  return {
    key: `${r.path}:commit:${c.sha}`,
    title: () => c.subject,
    sub: () => `${r.branch || r.name} · ${ago(c)} · ${c.sha}`,
    load: () => api.diff(groupId, r.path, c.sha),
  };
}

const fileDiffs = (roots: ChangeRoot[], groupId: number, api: Api): OpenDiff[] =>
  roots.flatMap((r) => filesOf(r).map((f) => fileDiffOf(r, f, groupId, api)));

/** What there is to see of a place without a changed file. */
function commitDiff(roots: ChangeRoot[], groupId: number, api: Api): OpenDiff | undefined {
  const r = roots.find((x) => x.ahead.length > 0 || x.recent.length > 0);
  if (!r) return undefined;
  return r.ahead.length > 0 ? aheadDiffOf(r, groupId, api) : commitDiffOf(r, r.recent[0], groupId, api);
}

function rowMenuHandlers(getItems: () => Action[], onRowMenu: (menu: RowMenuState) => void) {
  return {
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      const items = getItems();
      if (items.length) onRowMenu({ items, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (!isContextMenuKey(e)) return;
      const items = getItems();
      if (!items.length) return;
      e.preventDefault();
      onRowMenu({ items, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
    },
  };
}

function buildFileMenu(
  opts: { root: ChangeRoot; file: ChangeFile; groupId: number; openFileDiff: () => void },
  t: TFunction<["changes", "common"]>,
): Action[] {
  const { root, file, groupId, openFileDiff } = opts;
  return [
    { id: "diff", label: t("viewDiff"), icon: "diff", onSelect: openFileDiff },
    {
      id: "copy-path",
      label: t("copyPath"),
      icon: "copy",
      onSelect: () => void navigator.clipboard.writeText(file.path).catch((e) => actions.fail(errorText(e))),
    },
    ...(file.status !== "D" && inTauri && !isRemote(groupId)
      ? [
          {
            id: "reveal",
            label: isMac ? t("common:action.revealMac") : t("common:action.reveal"),
            icon: "folder",
            separatorBefore: true,
            onSelect: () => void reveal(joinPath(root.path, file.path)),
          },
        ]
      : []),
  ];
}

function buildCommitMenu(c: Commit, openCommitDiff: () => void, t: TFunction<["changes", "common"]>): Action[] {
  return [
    { id: "diff", label: t("viewDiff"), icon: "diff", onSelect: openCommitDiff },
    {
      id: "copy-sha",
      label: t("copySha"),
      icon: "copy",
      onSelect: () => void navigator.clipboard.writeText(c.sha).catch((e) => actions.fail(errorText(e))),
    },
    {
      id: "copy-msg",
      label: t("copyCommit"),
      icon: "quote",
      onSelect: () =>
        void navigator.clipboard.writeText(`${c.sha} ${c.subject}`).catch((e) => actions.fail(errorText(e))),
    },
  ];
}

/** Summed +added / -removed across a root's uncommitted files. */
function RootTotals({ root }: { root: ChangeRoot }) {
  let add = 0;
  let del = 0;
  for (const f of filesOf(root)) {
    if (typeof f.added === "number") add += f.added;
    if (typeof f.removed === "number") del += f.removed;
  }
  if (!add && !del) return null;
  return (
    <span className="change-counts">
      {add > 0 && <small className="chg-add">+{add}</small>}
      {del > 0 && <small className="chg-del">−{del}</small>}
    </span>
  );
}

function FileChangeRow({
  root,
  file,
  groupId,
  api,
  currentKey,
  onShow,
  onRowMenu,
}: {
  root: ChangeRoot;
  file: ChangeFile;
  groupId: number;
  api: Api;
  currentKey?: string;
  onShow: (diff: OpenDiff) => void;
  onRowMenu: (menu: RowMenuState) => void;
}) {
  const { t } = useTranslation(["changes", "common"]);
  const letter = statusLetter(file.status);
  const statusKey = statusOf(file.status);
  const { name, dir } = splitPath(file.path);
  const fileDiff = fileDiffOf(root, file, groupId, api);
  const openFileDiff = () => onShow(fileDiff);
  const menuHandlers = rowMenuHandlers(() => buildFileMenu({ root, file, groupId, openFileDiff }, t), onRowMenu);

  return (
    <button
      type="button"
      className="file change-row"
      aria-current={currentKey === fileDiff.key ? "page" : undefined}
      {...tip(file.path)}
      onClick={openFileDiff}
      {...menuHandlers}
    >
      <span
        className="change-status"
        data-kind={letter}
        {...tip(statusKey ? t(`status.${statusKey}.full`) : file.status)}
      >
        {letter}
      </span>
      <span className="file-name">{name}</span>
      <span className="change-dir clip">{dir}</span>
      <FileCounts status={file.status} added={file.added} removed={file.removed} />
    </button>
  );
}

function AheadChangeRow({
  root,
  groupId,
  api,
  currentKey,
  onShow,
  onRowMenu,
}: {
  root: ChangeRoot;
  groupId: number;
  api: Api;
  currentKey?: string;
  onShow: (diff: OpenDiff) => void;
  onRowMenu: (menu: RowMenuState) => void;
}) {
  const { t } = useTranslation(["changes", "common"]);
  const aheadDiff = aheadDiffOf(root, groupId, api);
  const openAheadDiff = () => onShow(aheadDiff);
  const menuHandlers = rowMenuHandlers(
    () => [{ id: "diff", label: t("viewDiff"), icon: "diff", onSelect: openAheadDiff }],
    onRowMenu,
  );

  return (
    <button
      type="button"
      className="file change-row"
      aria-current={currentKey === aheadDiff.key ? "page" : undefined}
      onClick={openAheadDiff}
      {...menuHandlers}
    >
      <Icon name="branch" size={16} />
      <span className="file-name">{aheadCount(root, "ahead")}</span>
    </button>
  );
}

function CommitChangeRow({
  root,
  commit,
  groupId,
  api,
  currentKey,
  onShow,
  onRowMenu,
}: {
  root: ChangeRoot;
  commit: Commit;
  groupId: number;
  api: Api;
  currentKey?: string;
  onShow: (diff: OpenDiff) => void;
  onRowMenu: (menu: RowMenuState) => void;
}) {
  const { t } = useTranslation(["changes", "common"]);
  const commitDiff = commitDiffOf(root, commit, groupId, api);
  const openCommitDiff = () => onShow(commitDiff);
  const menuHandlers = rowMenuHandlers(() => buildCommitMenu(commit, openCommitDiff, t), onRowMenu);

  return (
    <button
      type="button"
      className="file change-row"
      aria-current={currentKey === commitDiff.key ? "page" : undefined}
      onClick={openCommitDiff}
      {...menuHandlers}
    >
      <span className="file-name fill">{commit.subject}</span>
      <span className="change-when">{ago(commit)}</span>
    </button>
  );
}

function ChangeRootSection({
  root,
  groupId,
  api,
  isExpanded,
  card,
  who,
  forms,
  currentKey,
  onToggle,
  onShow,
  onRowMenu,
}: {
  root: ChangeRoot;
  groupId: number;
  api: Api;
  isExpanded: boolean;
  card: Card | undefined;
  who: Teammate | undefined;
  forms: Record<string, string>;
  currentKey?: string;
  onToggle: () => void;
  onShow: (diff: OpenDiff) => void;
  onRowMenu: (menu: RowMenuState) => void;
}) {
  const { t } = useTranslation(["changes", "common"]);
  const branchUrl = branchWebUrl(root.web, root.branch, root.pushed);
  const headMenu: Action[] =
    branchUrl && root.web
      ? [
          {
            id: "web",
            label: t("openWeb", { host: webHostName(root.web) }),
            icon: "external",
            onSelect: () => void openExternalUrl(branchUrl),
          },
        ]
      : [];
  const headMenuHandlers = rowMenuHandlers(() => headMenu, onRowMenu);

  return (
    <section className="change-root">
      <button
        type="button"
        className="task-body change-head"
        aria-expanded={isExpanded}
        {...tip(root.branch || root.name)}
        onClick={onToggle}
        {...headMenuHandlers}
      >
        <Icon name="chevron-right" size={16} />
        <span className="task-title clip fill">{card?.title ?? (root.branch || root.name)}</span>
        {root.files.some((f) => statusLetter(f.status) === "U") ? (
          <span className="task-flag warn">{t("mergeStatus.conflict")}</span>
        ) : filesOf(root).length ? (
          <RootTotals root={root} />
        ) : (
          <span className="task-count">{aheadCount(root, "commitCount")}</span>
        )}
        {who && (
          <span className="task-owner">
            <Avatar form={forms[who.name]} title={who.name} />
          </span>
        )}
      </button>

      <Unfold open={isExpanded}>
        <div className="branch-body">
          {filesOf(root).map((f) => (
            <FileChangeRow
              key={`${root.path}:file:${f.status}:${f.path}`}
              root={root}
              file={f}
              groupId={groupId}
              api={api}
              currentKey={currentKey}
              onShow={onShow}
              onRowMenu={onRowMenu}
            />
          ))}

          {root.ahead.length > 0 && (
            <AheadChangeRow
              root={root}
              groupId={groupId}
              api={api}
              currentKey={currentKey}
              onShow={onShow}
              onRowMenu={onRowMenu}
            />
          )}

          {root.recent.length > 0 && (
            <>
              <h4 className="line-head">{t("recentCommits")}</h4>
              {root.recent.map((c) => (
                <CommitChangeRow
                  key={`${root.path}:commit:${c.sha}`}
                  root={root}
                  commit={c}
                  groupId={groupId}
                  api={api}
                  currentKey={currentKey}
                  onShow={onShow}
                  onRowMenu={onRowMenu}
                />
              ))}
            </>
          )}
        </div>
      </Unfold>
    </section>
  );
}

function ChangesStatus({
  changes,
  retrying,
  hasRows,
  onRetry,
}: {
  changes: ReturnType<typeof groupChanges>;
  retrying: boolean;
  hasRows: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation("changes");
  if (changes?.partial && changes.error && !retrying) {
    return <PaneState text={t("listFailed")} error={changes.error} onRetry={onRetry} />;
  }
  if (!changes || (changes.partial && !hasRows)) {
    return <PaneState loading text={t("loading")} />;
  }
  if (changes.partial) {
    return <small className="changes-note">{t("loading")}</small>;
  }
  if (!hasRows) {
    const hasCommits = changes.roots.some((r) => r.recent.length > 0);
    return <PaneState text={t(hasCommits ? "allCommitted" : "noneInProject")} />;
  }
  return null;
}

export function ChangesList({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["changes", "common"]);
  const api = useStore((s) => s.api)!;

  const projectId = useStore((s) => mainOf(s.groups, groupId));
  const activeId = useStore((s) =>
    s.active !== null && mainOf(s.groups, s.active) === projectId ? s.active : projectId,
  );
  const inThread = activeId !== projectId;

  const changes = useStore((s) => groupChanges(s, projectId));
  const roots = changes?.roots ?? EMPTY;
  const detail = useLoadedDetail((o: OpenDiff) => o.load());
  const open = detail.shown?.item ?? null;
  // the row clicked is marked at once, before its diff shows
  const current = detail.asked;
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [waitingChoice, setWaitingChoice] = useState<boolean | null>(null);
  const [restOpened, setRestOpened] = useState<Record<number, boolean>>({});
  const [retrying, setRetrying] = useState(false);
  const groups = useStore((s) => s.groups);
  const allCards = useStore((s) => s.cards);
  const teamKey = useStore((s) => (s.members[activeId] ? activeId : projectId));
  const members = useTeam(teamKey);
  const forms = useForms(members);
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);

  const show = detail.show;
  const retry = async () => {
    setRetrying(true);
    await actions.readChanges(projectId);
    setRetrying(false);
  };

  const { cardById, threadCardIds } = useMemo(
    () => indexProjectCards(groups, allCards, projectId, activeId, inThread),
    [groups, allCards, projectId, activeId, inThread],
  );
  const memberByName = useMemo(() => new Map(members.map((m) => [m.name, m])), [members]);
  const { working, waiting, ownRoots, restRoots, split } = useMemo(
    () => partitionChanges(roots, inThread, projectId, activeId, threadCardIds),
    [roots, inThread, projectId, activeId, threadCardIds],
  );

  const waitingOpen = waitingChoice ?? working.length === 0;
  // (a thread without changes of its own opens at the project's)
  const restOpen = restOpened[activeId] ?? ownRoots.length === 0;
  const hasRows = working.length > 0 || waiting.length > 0;

  // the files the list shows now, in its order, for ← → in the open one. Those of the thread are counted apart from the
  // others, so that the number is the one its panel says.
  const { lists, first } = useMemo(() => {
    const shown = split ? [ownRoots, restOpen ? restRoots : []] : [[...working, ...(waitingOpen ? waiting : [])]];
    const lists = shown.map((roots) => fileDiffs(roots, projectId, api));
    return { lists, first: lists.flat()[0] ?? commitDiff(shown.flat(), projectId, api) };
  }, [split, ownRoots, restRoots, restOpen, working, waiting, waitingOpen, projectId, api]);
  // it opens at the first change
  useEffect(() => {
    if (!current && first) show(first);
  }, [current, first, show]);
  const stepOf = (o: OpenDiff): Step | undefined => {
    const list = lists.find((l) => l.some((x) => x.key === o.key));
    if (!list) return undefined;
    const at = list.findIndex((x) => x.key === o.key);
    return {
      at: at + 1,
      of: list.length,
      prev: at > 0 ? () => show(list[at - 1]) : undefined,
      next: at < list.length - 1 ? () => show(list[at + 1]) : undefined,
    };
  };

  const renderSection = (r: ChangeRoot) => {
    // where the open change is stands open, until it is folded
    const isExpanded = opened[r.path] ?? current?.key.startsWith(`${r.path}:`) ?? false;
    const card = r.card !== undefined ? cardById.get(r.card) : undefined;
    const who = card?.assignee ? memberByName.get(card.assignee) : undefined;
    return (
      <ChangeRootSection
        key={r.path}
        root={r}
        groupId={projectId}
        api={api}
        isExpanded={isExpanded}
        card={card}
        who={who}
        forms={forms}
        currentKey={current?.key}
        onToggle={() => setOpened((prev) => ({ ...prev, [r.path]: !isExpanded }))}
        onShow={show}
        onRowMenu={setRowMenu}
      />
    );
  };

  const list = (
    <Pane label={t("listLabel")}>
      <div className="changes-list">
        {!hasRows ? null : split ? (
          <>
            <section className="changes-group">
              <h3 className="line-head">{t("thisThread")}</h3>
              {ownRoots.map(renderSection)}
              {ownRoots.length === 0 && hasRows && <small className="changes-note">{t("noneInThread")}</small>}
            </section>
            {restRoots.length > 0 && (
              <section key="rest" className={`changes-section${restOpen ? " open" : ""}`}>
                <QuietLine
                  open={restOpen}
                  count={restRoots.length}
                  onClick={() => setRestOpened((prev) => ({ ...prev, [activeId]: !restOpen }))}
                >
                  {t("restOfProject")}
                </QuietLine>
                <Unfold open={restOpen}>{restRoots.map(renderSection)}</Unfold>
              </section>
            )}
          </>
        ) : (
          <>
            {working.map(renderSection)}
            {waiting.length > 0 && (
              <section key="waiting" className={`changes-section${waitingOpen ? " open" : ""}`}>
                <QuietLine open={waitingOpen} count={waiting.length} onClick={() => setWaitingChoice(!waitingOpen)}>
                  {t("waitingToMerge")}
                </QuietLine>
                <Unfold open={waitingOpen}>{waiting.map(renderSection)}</Unfold>
              </section>
            )}
          </>
        )}
        <ChangesStatus changes={changes} retrying={retrying} hasRows={hasRows} onRetry={() => void retry()} />
      </div>
    </Pane>
  );
  return (
    <>
      {hasRows ? (
        <PlaceColumns
          list={list}
          reader={open && <DiffReader groupId={projectId} detail={detail} step={stepOf(detail.asked ?? open)} />}
        />
      ) : (
        list
      )}
      {rowMenu && (
        <ContextMenu
          label={t("changeActions")}
          items={rowMenu.items}
          pos={rowMenu.pos}
          onClose={(refocus) => {
            const targetEl = rowMenu.returnEl;
            setRowMenu(null);
            if (refocus) targetEl?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}
