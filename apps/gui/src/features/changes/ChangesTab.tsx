// The 改动 tab: what the team changed, read-only. Recent turns with the files they touched, and every
// repository under the group's directory (submodules, nested repos, members' worktrees) with
// uncommitted files, unmerged commits and recent commits. Any item opens as a diff (the panel widens).
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { Icon } from "../../design";
import { currentLocale } from "../../i18n";
import { type ChangeRoot, type Commit, inTauri, type Turn, type TurnFile } from "../../lib/api";
import { hhmm } from "../../lib/format";
import { reveal } from "../../lib/reveal";
import { actions, useStore } from "../../lib/store";
import { Detail } from "../panel/Detail";
import { Diff } from "./Diff";

type Open = { title: string; sub: string; load: () => Promise<string | null>; reveal?: string };

/** git's one-letter status → the key of its name (`changes:status.<name>`). */
const STATUS = { M: "modified", A: "added", "?": "added", D: "deleted", R: "moved", U: "conflict" } as const;
const statusOf = (s: string) => STATUS[s as keyof typeof STATUS];

/** How long ago, in the app's language ("3 天前" / "3 days ago"). */
const RELATIVE: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];
function ago(c: Commit) {
  const d = c.committed_at ? new Date(c.committed_at) : null;
  if (!d || isNaN(+d)) return c.when;
  const secs = (d.getTime() - Date.now()) / 1000;
  const [unit, size] = RELATIVE.find(([, n]) => Math.abs(secs) >= n) ?? ["second", 1];
  return new Intl.RelativeTimeFormat(currentLocale(), { numeric: "auto", style: "short" }).format(
    Math.round(secs / size),
    unit,
  );
}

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

export function ChangesTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("changes");
  const api = useStore((s) => s.api)!;
  const runSeq = useStore((s) => s.runSeq);
  const focusRun = useStore((s) => s.changesRun);
  const focusFile = useStore((s) => s.changesFile);
  const cwd = useStore((s) => s.groups.find((g) => g.id === groupId)?.cwd ?? "");
  const [roots, setRoots] = useState<ChangeRoot[] | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  const [diff, setDiff] = useState<string | null | undefined>(undefined);
  const body = useRef<HTMLDivElement>(null);

  // refreshed whenever a turn starts or ends
  useEffect(() => {
    let live = true;
    Promise.all([api.changes(groupId), api.turns(groupId)]).then(
      ([c, tr]) => {
        if (!live) return;
        setRoots(c.roots);
        setTurns(tr);
        setErr("");
      },
      (e) => live && setErr(String((e as Error).message)),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, runSeq]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    open.load().then(
      (text) => live && setDiff(text),
      (e) => live && setDiff(t("readFailed", { error: String((e as Error).message) })),
    );
    return () => {
      live = false;
    };
  }, [open, t]);

  // the turn asked for is scrolled into view once its list is there
  const loaded = roots !== null;
  useEffect(() => {
    if (loaded && focusRun !== null && !open)
      body.current?.querySelector(".changes-turn.is-focus")?.scrollIntoView({ block: "nearest" });
  }, [loaded, focusRun, open]);

  const show = (o: Open) => {
    setDiff(undefined);
    setOpen(o);
  };
  const showTurnFile = (tr: Turn, f: TurnFile) =>
    show({
      title: f.path,
      sub: t("turnSub", { member: tr.member, time: hhmm(tr.ended_at ?? tr.started_at) }),
      load: async () => (f.diffable ? (await api.runDiff(tr.run, f.path)).text : null),
      reveal: f.status !== "D" ? joinPath(cwd, f.path) : undefined,
    });
  // a turn that changed one file opens on that file (once, when the turns arrive)
  const [autoOpened, setAutoOpened] = useState(false);
  if (!autoOpened && focusFile && turns.length) {
    setAutoOpened(true);
    const tr = turns.find((x) => x.run === focusRun);
    const f = tr?.files.find((x) => x.path === focusFile);
    if (tr && f) showTurnFile(tr, f);
  }

  if (open)
    return (
      <Detail
        back={t("back")}
        onBack={() => setOpen(null)}
        title={<span className="mono">{open.title}</span>}
        sub={open.sub}
        tools={
          open.reveal &&
          inTauri && (
            <button className="btn btn--sm btn--ghost" onClick={() => reveal(open.reveal!)}>
              <Icon name="folder" size={14} />
              {isMac ? t("revealMac") : t("reveal")}
            </button>
          )
        }
      >
        {diff === undefined ? (
          <div className="panel-quiet">{t("loading")}</div>
        ) : diff === null ? (
          <div className="panel-quiet">{t("notStored")}</div>
        ) : (
          <Diff text={diff} />
        )}
      </Detail>
    );

  const dirty = (roots ?? []).filter((r) => r.files.length || r.ahead.length);
  return (
    <div ref={body} className="ptab-body changes-body">
      <p className="ptab-note">{t("note")}</p>
      {err ? (
        <div className="err-msg">{err}</div>
      ) : roots === null ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : (
        <>
          {turns.length > 0 && (
            <section className="changes-sec">
              <h3>{t("byTurn")}</h3>
              {turns
                .filter((tr, i) => i < 8 || tr.run === focusRun)
                .map((tr) => (
                  <div className={`changes-turn ${tr.run === focusRun ? "is-focus" : ""}`} key={tr.run}>
                    <div className="changes-turn-head">
                      <b>{tr.member}</b>
                      <span className="t3">{hhmm(tr.ended_at ?? tr.started_at)}</span>
                      <span className="t4">{t("fileCount", { count: tr.files.length })}</span>
                    </div>
                    {tr.files.slice(0, tr.run === focusRun ? undefined : 30).map((f) => (
                      <button key={f.path} className="changes-file" onClick={() => showTurnFile(tr, f)}>
                        <Badge status={f.status} />
                        <span className="changes-path">{f.path}</span>
                        <Go />
                      </button>
                    ))}
                    {tr.run !== focusRun && tr.files.length > 30 && (
                      <button className="changes-file" onClick={() => actions.showChanges(tr.run)}>
                        <span className="changes-path t3">{t("moreFiles", { count: tr.files.length - 30 })}</span>
                      </button>
                    )}
                  </div>
                ))}
            </section>
          )}
          {roots.length === 0 && (
            <section className="changes-sec">
              <div className="panel-quiet">{turns.length ? t("noGitWithTurns") : t("noGit")}</div>
            </section>
          )}
          {roots.length > 0 && !dirty.length && (
            <section className="changes-sec">
              <div className="panel-quiet">
                <Icon name="check" size={14} />
                {t("allCommitted")}
              </div>
            </section>
          )}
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
                  key={f.path}
                  className="changes-file"
                  onClick={() =>
                    show({
                      title: f.path,
                      sub: t("uncommittedSub", { repo: r.name }),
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
                      title: t("aheadTitle", { repo: r.name, base: r.base ?? "" }),
                      sub: t("commitCount", { count: r.ahead.length }),
                      load: async () => (await api.diff(groupId, r.path, "ahead")).text,
                    })
                  }
                >
                  <Icon name="branch" size={14} />
                  <span className="changes-path">{t("ahead", { count: r.ahead.length, base: r.base ?? "" })}</span>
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
                          title: c.subject,
                          sub: `${r.name} · ${c.sha} · ${ago(c)}`,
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
        </>
      )}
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
