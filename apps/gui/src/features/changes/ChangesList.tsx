// What changed: read-only view of every repository and worktree under the project's directory, or only of those
// made for one thread's cards. First the ones being worked on, a row each that opens to its files (M/A/D/R/U), its
// unmerged commits and the recent ones; those that only wait to be merged are behind one line. No human git actions.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import i18n from "../../i18n";
import { type Card, type ChangeRoot, type Commit, errorText, inTauri, isRemote } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { branchWebUrl, webHostName } from "../../lib/gitWeb";
import { openExternalUrl, reveal } from "../../lib/reveal";
import { actions, EMPTY, groupChanges, useStore, useTeam } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { PaneState } from "../../ui/PaneState";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { type Step } from "../panel/DetailPage";
import { useLoadedDetail } from "../panel/useLoadedDetail";
import { DiffReader, FileCounts } from "./DiffReader";
import { aheadCount, joinPath, type OpenDiff, splitPath, statusLetter, statusOf } from "./files";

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

export function ChangesList({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["changes", "common"]);
  const api = useStore((s) => s.api)!;

  const changes = useStore((s) => groupChanges(s, groupId));
  const roots = changes?.roots ?? EMPTY;
  const detail = useLoadedDetail((o: OpenDiff) => o.load());
  const open = detail.shown?.item ?? null;
  // the row clicked is marked at once, before its diff shows
  const current = detail.asked;
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const allCards = useStore((s) => s.cards);
  const cards: Card[] = Object.values(allCards).flat();
  const members = useTeam(useStore((s) => s.active) ?? groupId);
  const forms = useForms(members);
  const [rowMenu, setRowMenu] = useState<{
    items: Action[];
    pos: { x: number; y: number };
    returnEl: HTMLButtonElement | null;
  } | null>(null);

  const show = detail.show;
  const retry = async () => {
    setRetrying(true);
    await actions.readChanges(groupId);
    setRetrying(false);
  };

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

  const working = roots.filter((r) => r.files.length > 0);
  const waiting = roots.filter((r) => !r.files.length && r.ahead.length > 0);
  const section = (r: ChangeRoot) => {
    // the only place there is starts open: its files are what one came for
    const isExpanded = opened[r.path] ?? (r === working[0] && working.length === 1);
    const branchUrl = branchWebUrl(r.web, r.branch, r.pushed);
    const headMenu: Action[] =
      branchUrl && r.web
        ? [
            {
              id: "web",
              label: t("graph.openWeb", { host: webHostName(r.web) }),
              icon: "external",
              onSelect: () => void openExternalUrl(branchUrl),
            },
          ]
        : [];
    const card = cards.find((c) => c.id === r.card);
    const who = members.find((m) => m.name === card?.assignee);

    return (
      <section className="change-root" key={r.path}>
        <button
          type="button"
          className="task-body change-head"
          aria-expanded={isExpanded}
          {...tip(r.branch || r.name)}
          onClick={() => setOpened((prev) => ({ ...prev, [r.path]: !isExpanded }))}
          onContextMenu={(e) => {
            e.preventDefault();
            if (headMenu.length)
              setRowMenu({ items: headMenu, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
          }}
          onKeyDown={(e) => {
            if (!isContextMenuKey(e) || !headMenu.length) return;
            e.preventDefault();
            setRowMenu({ items: headMenu, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
          }}
        >
          <Icon name="chevron-right" size={16} />
          <span className="task-title clip fill">{card?.title ?? (r.branch || r.name)}</span>
          {r.files.some((f) => statusLetter(f.status) === "U") ? (
            <span className="task-flag warn">{t("mergeStatus.conflict")}</span>
          ) : r.files.length ? (
            <RootTotals root={r} />
          ) : (
            <span className="task-count">{aheadCount(r, "commitCount")}</span>
          )}
          {who && (
            <span className="task-owner">
              <Avatar form={forms[who.name]} title={who.name} />
            </span>
          )}
        </button>

        <Unfold open={isExpanded}>
          <div className="branch-body">
            {r.files.map((f) => {
              const letter = statusLetter(f.status);
              const statusKey = statusOf(f.status);
              const itemKey = `${r.path}:file:${f.status}:${f.path}`;
              const { name, dir } = splitPath(f.path);
              const fileDiff: OpenDiff = {
                key: itemKey,
                oneFile: true,
                title: () => name,
                sub: () =>
                  [dir, r.branch || r.name, statusLetter(f.status) === "U" && i18n.t("changes:mergeStatus.conflict")]
                    .concat(i18n.t("changes:notCommitted"))
                    .filter(Boolean)
                    .join(" · "),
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
                  onSelect: () => void navigator.clipboard.writeText(f.path).catch((e) => actions.fail(errorText(e))),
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
                  <span className="file-name">{name}</span>
                  <span className="change-dir clip">{dir}</span>
                  <FileCounts status={f.status} added={f.added} removed={f.removed} />
                </button>
              );
            })}

            {r.ahead.length > 0 &&
              (() => {
                const aheadDiff: OpenDiff = {
                  key: `${r.path}:ahead`,
                  title: () => aheadCount(r, "ahead"),
                  sub: () => r.branch || r.name,
                  commits: r.ahead,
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
                    <Icon name="branch" size={16} />
                    <span className="file-name">{aheadCount(r, "ahead")}</span>
                  </button>
                );
              })()}

            {r.recent.length > 0 && (
              <>
                <h4 className="line-head">{t("recentCommits")}</h4>
                {r.recent.map((c) => {
                  const itemKey = `${r.path}:commit:${c.sha}`;
                  const commitDiff: OpenDiff = {
                    key: itemKey,
                    title: () => c.subject,
                    sub: () => `${r.branch || r.name} · ${ago(c)} · ${c.sha}`,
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
                      <span className="file-name fill">{c.subject}</span>
                      <span className="change-when">{ago(c)}</span>
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </Unfold>
      </section>
    );
  };

  return (
    <>
      <div className="changes-list">
        {working.map(section)}
        {waiting.length > 0 && (
          <section>
            <QuietLine open={waitingOpen} count={waiting.length} onClick={() => setWaitingOpen(!waitingOpen)}>
              {t("waitingToMerge")}
            </QuietLine>
            <Unfold open={waitingOpen}>{waiting.map(section)}</Unfold>
          </section>
        )}
        {changes?.partial && changes.error && !retrying ? (
          <PaneState text={t("listFailed")} error={changes.error} onRetry={() => void retry()} />
        ) : !changes || (changes.partial && !working.length && !waiting.length) ? (
          <PaneState loading text={t("loading")} />
        ) : changes.partial ? (
          <small className="changes-note">{t("loading")}</small>
        ) : (
          !working.length && !waiting.length && <PaneState text={t("allCommitted")} />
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

      {open && <DiffReader groupId={groupId} back={t("back")} detail={detail} step={stepOf(detail.asked ?? open)} />}
    </>
  );
}
