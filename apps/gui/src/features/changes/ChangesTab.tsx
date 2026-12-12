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

/** A file's change: a short badge, the full word in its tooltip. */
function Badge({ status }: { status: string }) {
  const { t } = useTranslation("changes");
  const name = statusOf(status);
  return (
    <span className={`chg chg--${status === "?" ? "A" : status}`} title={name ? t(`status.${name}.full`) : status}>
      {name ? t(`status.${name}.short`) : status}
    </span>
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
          open.reveal &&
          inTauri &&
          // a paired computer's folders are not on this one
          !isRemote(groupId) && (
            <button className="btn btn--sm btn--ghost" onClick={() => reveal(open.reveal!)}>
              <Icon name="folder" size={14} />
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
    <div className="ptab-body changes-body">
      <p className="ptab-note">{t("note")}</p>
      {!dirty.length && (
        <section className="changes-sec">
          <div className="panel-quiet">
            <Icon name="check" size={14} />
            {t("allCommitted")}
          </div>
        </section>
      )}
      {!!changes?.hidden && <p className="ptab-note">{t("rootsHidden", { count: changes.hidden })}</p>}
      {roots.map((r) => (
        <section className="changes-sec" key={r.path}>
          <h3 title={r.path}>
            <span className="changes-root">{r.name}</span>
            <span className="changes-kind">{t(`kind.${r.kind}`)}</span>
            {r.branch && <span className="t4 mono">{r.branch}</span>}
          </h3>
          {r.files.length > 0 && <div className="changes-label">{t("uncommittedLabel")}</div>}
          {r.files.map((f) => (
            <button
              key={`${f.status}:${f.path}`}
              className="changes-file"
              onClick={() =>
                show({
                  title: () => f.path,
                  sub: () => i18n.t("changes:uncommittedSub", { repo: r.name }),
                  load: async () => (await api.diff(groupId, r.path, "working", f.path)).text,
                  reveal: f.status !== "D" ? joinPath(r.path, f.path) : undefined,
                })
              }
            >
              <Badge status={f.status} />
              <span className="changes-path">{f.path}</span>
              <Go />
            </button>
          ))}
          {r.ahead.length > 0 && (
            <button
              className="changes-file changes-ahead"
              onClick={() =>
                show({
                  title: () => i18n.t("changes:aheadTitle", { repo: r.name, base: r.base ?? "" }),
                  sub: () => aheadCount(r, "commitCount"),
                  load: async () => (await api.diff(groupId, r.path, "ahead")).text,
                })
              }
            >
              <Icon name="branch" size={14} />
              <span className="changes-path">{aheadCount(r, "ahead")}</span>
              <Go />
            </button>
          )}
          {r.recent.length > 0 && (
            <details className="changes-recent">
              <summary>{t("recentCommits")}</summary>
              {r.recent.map((c) => (
                <button
                  key={c.sha}
                  className="changes-file"
                  onClick={() =>
                    show({
                      title: () => c.subject,
                      sub: () => `${r.name} · ${c.sha} · ${ago(c)}`,
                      load: async () => (await api.diff(groupId, r.path, c.sha)).text,
                    })
                  }
                >
                  <span className="mono t4">{c.sha}</span>
                  <span className="changes-path">{c.subject}</span>
                  <span className="t4" title={c.committed_at}>
                    {ago(c)}
                  </span>
                </button>
              ))}
            </details>
          )}
        </section>
      ))}
    </div>
  );
}

/** The row opens its diff: said on every row, quietly (the arrow moves on hover and focus). */
function Go() {
  const { t } = useTranslation("changes");
  return (
    <span className="changes-go">
      {t("viewDiff")}
      <Icon name="chevron-right" size={12} />
    </span>
  );
}
