// The 改动 tab: what the team changed, read-only. Recent turns with the files they touched, and every
// repository under the group's directory (submodules, nested repos, members' worktrees) with
// uncommitted files, unmerged commits and recent commits. Any item opens as a diff (the panel widens).
import { useEffect, useRef, useState } from "react";

import { Icon } from "../../design";
import { type ChangeRoot, inTauri, type Turn, type TurnFile } from "../../lib/api";
import { hhmm } from "../../lib/format";
import { reveal } from "../../lib/reveal";
import { actions, useStore } from "../../lib/store";
import { Detail } from "../panel/Detail";
import { Diff } from "./Diff";

type Open = { title: string; sub: string; load: () => Promise<string | null>; reveal?: string };

const KIND: Record<ChangeRoot["kind"], string> = {
  repo: "git 仓库",
  nested: "嵌套仓库",
  submodule: "子模块",
  worktree: "成员分支",
};
const STATUS: Record<string, string> = { M: "修改", A: "新增", D: "删除", R: "移动", "?": "新增", U: "冲突" };

function joinPath(dir: string, rel: string) {
  return `${dir.replace(/[\\/]+$/, "")}/${rel}`;
}

export function ChangesTab({ groupId }: { groupId: number }) {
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
      ([c, t]) => {
        if (!live) return;
        setRoots(c.roots);
        setTurns(t);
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
      (e) => live && setDiff(`（读取失败：${String((e as Error).message)}）`),
    );
    return () => {
      live = false;
    };
  }, [open]);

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
  const showTurnFile = (t: Turn, f: TurnFile) =>
    show({
      title: f.path,
      sub: `${t.member} · ${hhmm(t.ended_at ?? t.started_at)} 这一轮`,
      load: async () => (f.diffable ? (await api.runDiff(t.run, f.path)).text : null),
      reveal: f.status !== "D" ? joinPath(cwd, f.path) : undefined,
    });
  // a turn that changed one file opens on that file (once, when the turns arrive)
  const [autoOpened, setAutoOpened] = useState(false);
  if (!autoOpened && focusFile && turns.length) {
    setAutoOpened(true);
    const t = turns.find((x) => x.run === focusRun);
    const f = t?.files.find((x) => x.path === focusFile);
    if (t && f) showTurnFile(t, f);
  }

  if (open)
    return (
      <Detail
        back="返回改动"
        onBack={() => setOpen(null)}
        title={<span className="mono">{open.title}</span>}
        sub={open.sub}
        tools={
          open.reveal &&
          inTauri && (
            <button className="btn btn--sm btn--ghost" onClick={() => reveal(open.reveal!)}>
              <Icon name="folder" size={14} />
              在文件夹中显示
            </button>
          )
        }
      >
        {diff === undefined ? (
          <div className="panel-quiet">正在读取…</div>
        ) : diff === null ? (
          <div className="panel-quiet">这个文件太大或不是文本，只记录了它被改动，没有保存内容。</div>
        ) : (
          <Diff text={diff} />
        )}
      </Detail>
    );

  const dirty = (roots ?? []).filter((r) => r.files.length || r.ahead.length);
  return (
    <div ref={body} className="ptab-body changes-body">
      <p className="ptab-note">团队在这个目录里改了哪些文件（只能看，不能改）</p>
      {err ? (
        <div className="err-msg">{err}</div>
      ) : roots === null ? (
        <div className="panel-quiet">正在读取…</div>
      ) : (
        <>
          {turns.length > 0 && (
            <section className="changes-sec">
              <h3>每一轮改了</h3>
              {turns
                .filter((t, i) => i < 8 || t.run === focusRun)
                .map((t) => (
                  <div className={`changes-turn ${t.run === focusRun ? "is-focus" : ""}`} key={t.run}>
                    <div className="changes-turn-head">
                      <b>{t.member}</b>
                      <span className="t3">{hhmm(t.ended_at ?? t.started_at)}</span>
                      <span className="t4">{t.files.length} 个文件</span>
                    </div>
                    {t.files.slice(0, t.run === focusRun ? undefined : 30).map((f) => (
                      <button key={f.path} className="changes-file" onClick={() => showTurnFile(t, f)}>
                        <span className={`chg chg--${f.status === "?" ? "A" : f.status}`}>
                          {STATUS[f.status] ?? f.status}
                        </span>
                        <span className="changes-path">{f.path}</span>
                        <Go />
                      </button>
                    ))}
                    {t.run !== focusRun && t.files.length > 30 && (
                      <button className="changes-file" onClick={() => actions.showChanges(t.run)}>
                        <span className="changes-path t3">还有 {t.files.length - 30} 个文件…</span>
                      </button>
                    )}
                  </div>
                ))}
            </section>
          )}
          {roots.length === 0 && (
            <section className="changes-sec">
              <div className="panel-quiet">
                {turns.length
                  ? "这个目录不是 git 仓库：上面按轮列出了团队改过的文件。"
                  : "这个目录不是 git 仓库。从下一轮起，每一轮改了哪些文件会列在这里。"}
              </div>
            </section>
          )}
          {roots.length > 0 && !dirty.length && (
            <section className="changes-sec">
              <div className="panel-quiet">
                <Icon name="check" size={14} />
                文件里的改动都已提交到 git
              </div>
            </section>
          )}
          {roots.map((r) => (
            <section className="changes-sec" key={r.path}>
              <h3 title={r.path}>
                <span className="changes-root">{r.name}</span>
                <span className="changes-kind">{KIND[r.kind]}</span>
                {r.branch && <span className="t4 mono">{r.branch}</span>}
              </h3>
              {r.files.length > 0 && <div className="changes-label">还没提交（已在文件里，还没记进 git 历史）</div>}
              {r.files.map((f) => (
                <button
                  key={f.path}
                  className="changes-file"
                  onClick={() =>
                    show({
                      title: f.path,
                      sub: `${r.name} · 还没提交`,
                      load: async () => (await api.diff(groupId, r.path, "working", f.path)).text,
                      reveal: f.status !== "D" ? joinPath(r.path, f.path) : undefined,
                    })
                  }
                >
                  <span className={`chg chg--${f.status === "?" ? "A" : f.status}`}>
                    {STATUS[f.status] ?? f.status}
                  </span>
                  <span className="changes-path">{f.path}</span>
                  <Go />
                </button>
              ))}
              {r.ahead.length > 0 && (
                <button
                  className="changes-file changes-ahead"
                  onClick={() =>
                    show({
                      title: `${r.name} 还没合入 ${r.base} 的改动`,
                      sub: `${r.ahead.length} 个提交`,
                      load: async () => (await api.diff(groupId, r.path, "ahead")).text,
                    })
                  }
                >
                  <Icon name="branch" size={14} />
                  <span className="changes-path">
                    {r.ahead.length} 个提交还没合入 {r.base}
                  </span>
                  <Go />
                </button>
              )}
              {r.recent.length > 0 && (
                <details className="changes-recent">
                  <summary>最近的 git 提交</summary>
                  {r.recent.map((c) => (
                    <button
                      key={c.sha}
                      className="changes-file"
                      onClick={() =>
                        show({
                          title: c.subject,
                          sub: `${r.name} · ${c.sha} · ${c.when}`,
                          load: async () => (await api.diff(groupId, r.path, c.sha)).text,
                        })
                      }
                    >
                      <span className="mono t4">{c.sha}</span>
                      <span className="changes-path">{c.subject}</span>
                      <span className="t4">{c.when}</span>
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
  return (
    <span className="changes-go">
      看改动
      <Icon name="chevron-right" size={12} />
    </span>
  );
}
