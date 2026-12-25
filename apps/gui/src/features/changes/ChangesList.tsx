// What changed: read-only view of every repository and worktree under the project's directory, or only of those
// made for one thread's cards, with collapsible branch sections, read-only merge/uncommitted
// status, M/A/D/R/U file rows, unmerged commits, and recent commits. No human git actions.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { Icon } from "../../design";
import i18n from "../../i18n";
import { type ChangeRoot, type Commit, errorText, inTauri, isRemote, sibling } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { branchWebUrl, webUrlLabel } from "../../lib/gitWeb";
import { openExternalUrl, reveal } from "../../lib/reveal";
import { actions, EMPTY, groupChanges, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { Detail } from "../panel/Detail";
import { type Step } from "../panel/DetailPage";
import { useLoadedDetail } from "../panel/useLoadedDetail";
import { DiffView } from "./Diff";

/** An open diff target. Heading getters run on render so they follow a language switch. */
export interface OpenDiff {
  key: string;
  title: () => string;
  sub: () => string;
  branch?: string;
  base?: string | null;
  filePath?: string;
  commits?: Commit[];
  aheadLabel?: () => string;
  load: () => Promise<string>;
  reveal?: string;
}

/** git's one-letter status → the key of its name (`changes:status.<name>`). */
const STATUS = { M: "modified", A: "added", "?": "added", D: "deleted", R: "moved", U: "conflict" } as const;
const statusOf = (s: string) => STATUS[s as keyof typeof STATUS];
const statusLetter = (s: string) => (s === "?" ? "A" : s);

/** When a commit was made, in the app's language (git's English when the daemon predates committed_at). */
const ago = (c: Commit) => (c.committed_at && timeAgo(c.committed_at)) || c.when;

function joinPath(dir: string, rel: string) {
  return `${dir.replace(/[\\/]+$/, "")}/${rel}`;
}

/** An older daemon lists at most 30 commits ahead and no total: 30 may then mean more. */
const AHEAD_LISTED = 30;

/** A root's commits not yet in its base, counted ("30+" when an older daemon gives no total). */
function aheadCount(r: ChangeRoot, key: "ahead" | "commitCount") {
  const base = r.base ?? "";
  if (r.ahead_total !== undefined) return i18n.t(`changes:${key}`, { count: r.ahead_total, base });
  return r.ahead.length >= AHEAD_LISTED
    ? i18n.t(`changes:${key}`, { count: r.ahead.length, base, context: "more" })
    : i18n.t(`changes:${key}`, { count: r.ahead.length, base });
}

/** Read-only status summary for a branch/root, derived strictly from real git data. */
function BranchStatus({ root }: { root: ChangeRoot }) {
  const { t } = useTranslation("changes");
  const hasConflict = root.files.some((f) => f.status === "U");
  if (hasConflict) {
    return (
      <span className="branch-status" data-merge="conflict">
        <Icon name="warning" size={14} />
        <span className="clip">{t("mergeStatus.conflict")}</span>
      </span>
    );
  }
  if (root.ahead.length > 0) {
    return (
      <span className="branch-status" data-merge="ahead">
        <Icon name="branch" size={14} />
        <span className="clip">{aheadCount(root, "ahead")}</span>
      </span>
    );
  }
  if (root.files.length > 0) {
    return (
      <span className="branch-status" data-merge="dirty">
        <Icon name="edit" size={14} />
        <span className="clip">{t("mergeStatus.uncommitted", { count: root.files.length })}</span>
      </span>
    );
  }
  return (
    <span className="branch-status" data-merge="clean">
      <Icon name="done" size={14} />
      <span className="clip">{t("allCommitted")}</span>
    </span>
  );
}

/** A file's change counts (`+54 −8`), or the change word when git can't count lines (or deleted/conflict). */
function FileCounts({ status, added, removed }: { status: string; added?: number | null; removed?: number | null }) {
  const { t } = useTranslation("changes");
  const name = statusOf(status);
  const word = name ? t(`status.${name}.short`) : status;
  const counted = typeof added === "number" && typeof removed === "number" && status !== "D" && status !== "U";
  const wordTone = status === "D" ? "is-bad" : status === "U" ? "is-warn" : "";
  return (
    <span className="change-counts" {...tip(name ? t(`status.${name}.full`) : status)}>
      {counted ? (
        <>
          {added > 0 && <small className="chg-add">+{added}</small>}
          {removed > 0 && <small className="chg-del">−{removed}</small>}
          {!added && !removed && <small className="chg-word">{word}</small>}
        </>
      ) : (
        <small className={`chg-word ${wordTone}`}>{word}</small>
      )}
    </span>
  );
}

/** Summed +added / -removed across a root's uncommitted files. */
function RootTotals({ root }: { root: ChangeRoot }) {
  let add = 0;
  let del = 0;
  for (const f of root.files) {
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

/** `thread`: only that thread's own work; without it the whole project's. */
export function ChangesList({ groupId, thread }: { groupId: number; thread?: number }) {
  const { t } = useTranslation(["changes", "common"]);
  const api = useStore((s) => s.api)!;

  const changes = useStore((s) => groupChanges(s, groupId));
  const all = changes?.roots ?? EMPTY;
  // (an older daemon does not say whose they are: all)
  const own = thread !== undefined && !!changes?.placed;
  const roots = own ? all.filter((r) => r.thread !== undefined && sibling(groupId, r.thread) === thread) : all;
  const detail = useLoadedDetail((o: OpenDiff) => o.load());
  const open = detail.shown?.item ?? null;
  const diff = detail.shown?.value;
  const diffErr = detail.shown?.error ?? null;
  // the row clicked is marked at once, before its diff shows
  const current = detail.asked;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [rowMenu, setRowMenu] = useState<{
    items: Action[];
    pos: { x: number; y: number };
    returnEl: HTMLButtonElement | null;
  } | null>(null);

  const show = detail.show;
  const retry = detail.retry;

  const toggleRoot = (path: string) => setCollapsed((prev) => ({ ...prev, [path]: !prev[path] }));
  // every diff the list offers, in its order (filled while the list draws), for ← → in the open one
  const openers: OpenDiff[] = [];
  const stepOf = (o: OpenDiff): Step | undefined => {
    const at = openers.findIndex((x) => x.key === o.key);
    if (at < 0) return undefined;
    return {
      at: at + 1,
      of: openers.length,
      prev: at > 0 ? () => show(openers[at - 1]) : undefined,
      next: at < openers.length - 1 ? () => show(openers[at + 1]) : undefined,
    };
  };

  const activeRoot = open ? roots.find((r) => open.key.startsWith(`${r.path}:`)) : undefined;

  return (
    <>
      <div className="changes-list">
        {roots.map((r) => {
          const isDirty = r.files.length > 0 || r.ahead.length > 0;
          const hasBody = isDirty || r.recent.length > 0;
          const isExpanded = !collapsed[r.path];
          const repoLabel = `${t(`kind.${r.kind}`)} · ${r.name}`;

          // A completely clean root with no recent commits renders as a single quiet repo line.
          if (!hasBody) {
            return (
              <section className="file-group" key={r.path}>
                <div className="repo-row" {...tip(r.path)}>
                  <Icon name="folder" size={14} />
                  <span className="clip fill">{repoLabel}</span>
                  <span className="meta">{t("noChanges")}</span>
                </div>
              </section>
            );
          }

          const branchUrl = branchWebUrl(r.web, r.branch, r.pushed);

          return (
            <section className="file-group" key={r.path}>
              <div className="repo-row" {...tip(r.path)}>
                <Icon name="folder" size={14} />
                <span className="clip fill">{repoLabel}</span>
                {r.base && (
                  <span className="branch-path">
                    <Icon name="branch" size={13} />
                    <span className="clip">{r.base}</span>
                  </span>
                )}
              </div>

              <div
                role="button"
                tabIndex={0}
                className="branch-disclosure"
                aria-expanded={isExpanded}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("a")) return;
                  toggleRoot(r.path);
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleRoot(r.path);
                  }
                }}
              >
                <span className="branch-caption">
                  <Icon name="chevron-down" size={14} />
                  {branchUrl ? (
                    <span className="branch-name fill">
                      <a
                        className="branch-link clip"
                        href={branchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        {...tip(webUrlLabel(branchUrl))}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (inTauri) {
                            e.preventDefault();
                            void openExternalUrl(branchUrl);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.stopPropagation();
                        }}
                      >
                        {r.branch}
                      </a>
                    </span>
                  ) : (
                    <b className="clip fill">{r.branch || r.name}</b>
                  )}
                  <RootTotals root={r} />
                </span>
                <span className="merge-line">
                  <BranchStatus root={r} />
                </span>
              </div>

              <Unfold open={isExpanded}>
                <div className="branch-body">
                  {r.files.map((f) => {
                    const letter = statusLetter(f.status);
                    const statusKey = statusOf(f.status);
                    const itemKey = `${r.path}:file:${f.status}:${f.path}`;
                    const fileDiff: OpenDiff = {
                      key: itemKey,
                      title: () => f.path,
                      sub: () => i18n.t("changes:uncommittedSub", { repo: r.name }),
                      branch: r.branch || r.name,
                      base: r.base,
                      filePath: f.path,
                      load: async () => (await api.diff(groupId, r.path, "working", f.path)).text,
                      reveal: f.status !== "D" ? joinPath(r.path, f.path) : undefined,
                    };
                    openers.push(fileDiff);
                    const openFileDiff = () => show(fileDiff);
                    const fileMenu = (): Action[] => [
                      { id: "diff", label: t("viewDiff"), icon: "diff", onSelect: openFileDiff },
                      {
                        id: "copy-path",
                        label: t("copyPath"),
                        icon: "copy",
                        onSelect: () =>
                          void navigator.clipboard.writeText(f.path).catch((e) => actions.fail(errorText(e))),
                      },
                      ...(f.status !== "D" && inTauri && !isRemote(groupId)
                        ? [
                            {
                              id: "reveal",
                              label: isMac ? t("common:action.revealMac") : t("common:action.reveal"),
                              icon: "folder",
                              separatorBefore: true,
                              onSelect: () => void reveal(joinPath(r.path, f.path)),
                            },
                          ]
                        : []),
                    ];
                    return (
                      <button
                        key={itemKey}
                        type="button"
                        className="file change-row"
                        aria-current={current?.key === itemKey ? "page" : undefined}
                        {...tip(f.path)}
                        onClick={openFileDiff}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setRowMenu({
                            items: fileMenu(),
                            pos: { x: e.clientX, y: e.clientY },
                            returnEl: e.currentTarget,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (!isContextMenuKey(e)) return;
                          e.preventDefault();
                          setRowMenu({
                            items: fileMenu(),
                            pos: anchorFromElement(e.currentTarget),
                            returnEl: e.currentTarget,
                          });
                        }}
                      >
                        <span
                          className="change-status"
                          data-kind={letter}
                          {...tip(statusKey ? t(`status.${statusKey}.full`) : f.status)}
                        >
                          {letter}
                        </span>
                        <span className="file-name">{f.path}</span>
                        <FileCounts status={f.status} added={f.added} removed={f.removed} />
                      </button>
                    );
                  })}

                  {r.ahead.length > 0 &&
                    (() => {
                      const aheadDiff: OpenDiff = {
                        key: `${r.path}:ahead`,
                        title: () => i18n.t("changes:aheadTitle", { repo: r.name, base: r.base ?? "" }),
                        sub: () => aheadCount(r, "commitCount"),
                        branch: r.branch || r.name,
                        base: r.base,
                        commits: r.ahead,
                        aheadLabel: () => aheadCount(r, "ahead"),
                        load: async () => (await api.diff(groupId, r.path, "ahead")).text,
                      };
                      openers.push(aheadDiff);
                      const openAheadDiff = () => show(aheadDiff);
                      const aheadMenu = (): Action[] => [
                        { id: "diff", label: t("viewDiff"), icon: "diff", onSelect: openAheadDiff },
                      ];
                      return (
                        <button
                          type="button"
                          className="file change-row"
                          aria-current={current?.key === `${r.path}:ahead` ? "page" : undefined}
                          onClick={openAheadDiff}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setRowMenu({
                              items: aheadMenu(),
                              pos: { x: e.clientX, y: e.clientY },
                              returnEl: e.currentTarget,
                            });
                          }}
                          onKeyDown={(e) => {
                            if (!isContextMenuKey(e)) return;
                            e.preventDefault();
                            setRowMenu({
                              items: aheadMenu(),
                              pos: anchorFromElement(e.currentTarget),
                              returnEl: e.currentTarget,
                            });
                          }}
                        >
                          <Icon name="branch" size={14} />
                          <span className="file-name">{aheadCount(r, "ahead")}</span>
                          <Icon name="chevron-right" size={14} />
                        </button>
                      );
                    })()}

                  {r.recent.length > 0 && (
                    <>
                      <h4>{t("recentCommits")}</h4>
                      {r.recent.map((c) => {
                        const itemKey = `${r.path}:commit:${c.sha}`;
                        const commitDiff: OpenDiff = {
                          key: itemKey,
                          title: () => c.subject,
                          sub: () => `${r.name} · ${c.sha} · ${ago(c)}`,
                          branch: r.branch || r.name,
                          base: r.base,
                          load: async () => (await api.diff(groupId, r.path, c.sha)).text,
                        };
                        openers.push(commitDiff);
                        const openCommitDiff = () => show(commitDiff);
                        const commitMenu = (): Action[] => [
                          { id: "diff", label: t("viewDiff"), icon: "diff", onSelect: openCommitDiff },
                          {
                            id: "copy-sha",
                            label: t("copySha"),
                            icon: "copy",
                            onSelect: () =>
                              void navigator.clipboard.writeText(c.sha).catch((e) => actions.fail(errorText(e))),
                          },
                          {
                            id: "copy-msg",
                            label: t("copyCommit"),
                            icon: "quote",
                            onSelect: () =>
                              void navigator.clipboard
                                .writeText(`${c.sha} ${c.subject}`)
                                .catch((e) => actions.fail(errorText(e))),
                          },
                        ];
                        return (
                          <button
                            key={itemKey}
                            type="button"
                            className="file change-row"
                            aria-current={current?.key === itemKey ? "page" : undefined}
                            {...tip(`${c.sha} · ${ago(c)}`)}
                            onClick={openCommitDiff}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setRowMenu({
                                items: commitMenu(),
                                pos: { x: e.clientX, y: e.clientY },
                                returnEl: e.currentTarget,
                              });
                            }}
                            onKeyDown={(e) => {
                              if (!isContextMenuKey(e)) return;
                              e.preventDefault();
                              setRowMenu({
                                items: commitMenu(),
                                pos: anchorFromElement(e.currentTarget),
                                returnEl: e.currentTarget,
                              });
                            }}
                          >
                            <span className="file-name">{c.subject}</span>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              </Unfold>
            </section>
          );
        })}
        {changes?.partial && <small className="changes-note">{t("loading")}</small>}
        {own && !roots.length && !changes.partial && <small className="changes-note">{t("noneInThread")}</small>}
        {!own && !!changes?.hidden && (
          <small className="changes-note">{t("rootsHidden", { count: changes.hidden })}</small>
        )}
      </div>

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

      {open && (
        <Detail
          back={t("back")}
          onBack={detail.close}
          wide
          step={stepOf(current ?? open)}
          shows={open.key}
          className="diff-reader"
          title={null}
          tools={
            diff ? (
              <button type="button" className="btn mini ghost" onClick={() => void navigator.clipboard.writeText(diff)}>
                <Icon name="copy" size={14} />
                {t("common:action.copy")}
              </button>
            ) : undefined
          }
          actions={
            open.reveal &&
            inTauri &&
            // a paired computer's folders are not on this one
            !isRemote(groupId) && (
              <button type="button" className="btn" onClick={() => reveal(open.reveal!)}>
                <Icon name="folder" />
                {isMac ? t("common:action.revealMac") : t("common:action.reveal")}
              </button>
            )
          }
        >
          <DiffView
            branch={open.branch}
            base={open.base}
            status={activeRoot ? <BranchStatus root={activeRoot} /> : undefined}
            title={open.title()}
            sub={open.sub()}
            filePath={open.filePath}
            commits={open.commits}
            aheadLabel={open.aheadLabel?.()}
            text={diff}
            error={diffErr}
            onRetry={retry}
          />
        </Detail>
      )}
    </>
  );
}
