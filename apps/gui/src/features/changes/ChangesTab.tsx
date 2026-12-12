// The 改动 tab: what the team changed, read-only, from git. Every repository under the group's directory (submodules, nested repos, members' worktrees) with
// uncommitted files, unmerged commits and recent commits. Any item opens as a diff (the panel widens).
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { Icon } from "../../design";
import i18n from "../../i18n";
import { type ChangeRoot, type Commit, errorText, inTauri, isRemote } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { reveal } from "../../lib/reveal";
import { EMPTY, groupChanges, useStore } from "../../lib/store";
import { Detail } from "../panel/Detail";
import { Diff } from "./Diff";

/** An open diff. Its heading is worked out when it renders, so it follows a language switch. */
type Open = { title: () => string; sub: () => string; load: () => Promise<string>; reveal?: string };

/** git's one-letter status → the key of its name (`changes:status.<name>`). */
const STATUS = { M: "modified", A: "added", "?": "added", D: "deleted", R: "moved", U: "conflict" } as const;
const statusOf = (s: string) => STATUS[s as keyof typeof STATUS];

/** When a commit was made, in the app's language (git's English when the daemon predates committed_at). */
const ago = (c: Commit) => (c.committed_at && timeAgo(c.committed_at)) || c.when;

function joinPath(dir: string, rel: string) {
  return `${dir.replace(/[\\/]+$/, "")}/${rel}`;
}

/** A file's change at the row's end: its lines added and removed (`+54 −8`), or the change in words
 *  (修改, 新增…) when git can't count them (binary files, older daemons). A deletion or a conflict is
 *  always named. */
function Status({ status, added, removed }: { status: string; added?: number | null; removed?: number | null }) {
  const { t } = useTranslation("changes");
  const name = statusOf(status);
  const word = name ? t(`status.${name}.short`) : status;
  const counted = typeof added === "number" && typeof removed === "number" && status !== "D" && status !== "U";
  return (
    <small className={`chg chg--${status === "?" ? "A" : status}`} title={name ? t(`status.${name}.full`) : status}>
      {counted ? (
        <>
          {added > 0 && <span className="chg-add">+{added}</span>}
          {removed > 0 && <span className="chg-del">−{removed}</span>}
          {!added && !removed && word}
        </>
      ) : (
        word
      )}
    </small>
  );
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

export function ChangesTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["changes", "common"]);
  const api = useStore((s) => s.api)!;

  const changes = useStore((s) => groupChanges(s, groupId));
  const roots = changes?.roots ?? EMPTY;
  const [open, setOpen] = useState<Open | null>(null);
  const [diff, setDiff] = useState<string | undefined>(undefined);
  const [diffErr, setDiffErr] = useState<unknown>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    open.load().then(
      (text) => live && setDiff(text),
      (e) => live && setDiffErr(e),
    );
    return () => {
      live = false;
    };
  }, [open]);

  const show = (o: Open) => {
    setDiff(undefined);
    setDiffErr(null);
    setOpen(o);
  };

  if (open)
    return (
      <Detail
        back={t("back")}
        onBack={() => setOpen(null)}
        title={<span className="mono">{open.title()}</span>}
        sub={open.sub()}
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
        {diffErr ? (
          <div className="err-msg">{t("readFailed", { error: errorText(diffErr) })}</div>
        ) : diff === undefined ? (
          <div className="panel-quiet">{t("loading")}</div>
        ) : (
          <Diff text={diff} />
        )}
      </Detail>
    );

  const dirty = roots.filter((r) => r.files.length || r.ahead.length);
  return (
    <div className="changes">
      {roots.map((r, i) => (
        <section className="changes-root" key={r.path}>
          {/* the repository, its branch and how many files are not committed, on one line */}
          <div className="branch-name" title={`${r.path} · ${t(`kind.${r.kind}`)}`}>
            <span className="repo clip">{r.name}</span>
            {r.branch && (
              <>
                <Icon name="branch" size={14} />
                <span className="clip fill">{r.branch}</span>
              </>
            )}
            {r.files.length > 0 && <small>{t("fileCount", { count: r.files.length })}</small>}
          </div>
          {/* said once, under the first repository, when every one is clean */}
          {!dirty.length && i === 0 && (
            <div className="panel-note">
              <Icon name="check" size={16} />
              {t("allCommitted")}
            </div>
          )}
          {r.files.map((f) => (
            <button
              key={`${f.status}:${f.path}`}
              type="button"
              className="file"
              title={f.path}
              onClick={() =>
                show({
                  title: () => f.path,
                  sub: () => i18n.t("changes:uncommittedSub", { repo: r.name }),
                  load: async () => (await api.diff(groupId, r.path, "working", f.path)).text,
                  reveal: f.status !== "D" ? joinPath(r.path, f.path) : undefined,
                })
              }
            >
              <Icon name="file" />
              <span className="file-name">{f.path}</span>
              <Status status={f.status} added={f.added} removed={f.removed} />
            </button>
          ))}
          {r.ahead.length > 0 && (
            <button
              type="button"
              className="file"
              onClick={() =>
                show({
                  title: () => i18n.t("changes:aheadTitle", { repo: r.name, base: r.base ?? "" }),
                  sub: () => aheadCount(r, "commitCount"),
                  load: async () => (await api.diff(groupId, r.path, "ahead")).text,
                })
              }
            >
              <Icon name="branch" />
              <span className="file-name">{aheadCount(r, "ahead")}</span>
              <Icon name="chevron-right" size={14} />
            </button>
          )}
          {r.recent.length > 0 && (
            <>
              <h4>{t("recentCommits")}</h4>
              {r.recent.map((c) => (
                <button
                  key={c.sha}
                  type="button"
                  className="file"
                  title={`${c.subject} · ${ago(c)}`}
                  onClick={() =>
                    show({
                      title: () => c.subject,
                      sub: () => `${r.name} · ${c.sha} · ${ago(c)}`,
                      load: async () => (await api.diff(groupId, r.path, c.sha)).text,
                    })
                  }
                >
                  <Icon name="branch" />
                  <span className="file-name">{c.subject}</span>
                  <small className="mono">{c.sha}</small>
                </button>
              ))}
            </>
          )}
        </section>
      ))}
      {!!changes?.hidden && <small className="changes-note">{t("rootsHidden", { count: changes.hidden })}</small>}
    </div>
  );
}
