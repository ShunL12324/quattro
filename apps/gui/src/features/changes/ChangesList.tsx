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
import { type Step } from "../panel/DetailPage";
import { useLoadedDetail } from "../panel/useLoadedDetail";
import { BranchStatus, DiffReader, FileCounts } from "./DiffReader";
import { aheadCount, joinPath, type OpenDiff, statusLetter, statusOf } from "./files";

/** When a commit was made, in the app's language (git's English when the daemon predates committed_at). */
const ago = (c: Commit) => (c.committed_at && timeAgo(c.committed_at)) || c.when;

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
  // the row clicked is marked at once, before its diff shows
  const current = detail.asked;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [rowMenu, setRowMenu] = useState<{
    items: Action[];
    pos: { x: number; y: number };
    returnEl: HTMLButtonElement | null;
  } | null>(null);

  const show = detail.show;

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
        <DiffReader
          groupId={groupId}
          back={t("back")}
          detail={detail}
          step={stepOf(detail.asked ?? open)}
          root={activeRoot}
        />
      )}
    </>
  );
}
