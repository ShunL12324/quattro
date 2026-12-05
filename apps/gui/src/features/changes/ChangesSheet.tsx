// What the team changed, read-only: recent turns with the files they touched, and every
// repository under the group's directory (submodules, nested repos, members' worktrees) with
// uncommitted files, unmerged commits and recent commits. Any item opens as a diff.
import { useEffect, useRef, useState } from "react";

import { Icon } from "../../design";
import { type ChangeRoot, inTauri, type Turn } from "../../lib/api";
import { hhmm } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { Diff } from "./Diff";

type Open = { title: string; sub: string; load: () => Promise<string | null>; reveal?: string };

const KIND: Record<ChangeRoot["kind"], string> = {
  repo: "仓库",
  nested: "嵌套仓库",
  submodule: "子模块",
  worktree: "成员分支",
};
const STATUS: Record<string, string> = { M: "修改", A: "新增", D: "删除", R: "移动", "?": "新增", U: "冲突" };

function joinPath(dir: string, rel: string) {
  return `${dir.replace(/[\\/]+$/, "")}/${rel}`;
}

export function ChangesSheet({ groupId }: { groupId: number }) {
  const api = useStore((s) => s.api)!;
  const runSeq = useStore((s) => s.runSeq);
  const focusRun = useStore((s) => s.changesRun);
  const cwd = useStore((s) => s.groups.find((g) => g.id === groupId)?.cwd ?? "");
  const [roots, setRoots] = useState<ChangeRoot[] | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  const [diff, setDiff] = useState<string | null | undefined>(undefined);
  const close = useRef<HTMLButtonElement>(null);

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

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus({ preventScroll: true });
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      actions.showChanges(false);
    };
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("keydown", esc);
      opener?.focus({ preventScroll: true });
    };
  }, []);

  const show = (o: Open) => {
    setDiff(undefined);
    setOpen(o);
  };
  const reveal = async (path: string) => {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path).catch((e) => actions.fail(String((e as Error).message ?? e)));
  };

  const dirty = (roots ?? []).filter((r) => r.files.length || r.ahead.length);
  return (
    <div className="sheet slide-in changes">
      <div className="sheet-head">
        <div className="sheet-bar">
          {open ? (
            <button className="icon-btn" title="返回" onClick={() => setOpen(null)}>
              <Icon name="reply" size={16} />
            </button>
          ) : (
            <Icon name="branch" size={16} />
          )}
          <span className="changes-title grow">{open ? open.title : "改动"}</span>
          {open?.reveal && inTauri && (
            <button className="btn btn--sm btn--ghost" onClick={() => reveal(open.reveal!)}>
              <Icon name="folder" size={14} />
              在文件夹中显示
            </button>
          )}
          <button ref={close} className="icon-btn" title="关闭" onClick={() => actions.showChanges(false)}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="changes-sub t3">{open ? open.sub : "只读：团队在这个群的目录里改了什么"}</div>
      </div>
      <div className="sheet-body changes-body">
        {open ? (
          diff === undefined ? (
            <div className="panel-quiet">正在读取…</div>
          ) : diff === null ? (
            <div className="panel-quiet">这个文件太大或不是文本，只记录了它被改动，没有保存内容。</div>
          ) : (
            <Diff text={diff} />
          )
        ) : err ? (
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
                    <div
                      className={`changes-turn ${t.run === focusRun ? "is-focus" : ""}`}
                      key={t.run}
                      ref={t.run === focusRun ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                    >
                      <div className="changes-turn-head">
                        <b>{t.member}</b>
                        <span className="t3">{hhmm(t.ended_at ?? t.started_at)}</span>
                        <span className="t4">{t.files.length} 个文件</span>
                      </div>
                      {t.files.slice(0, t.run === focusRun ? undefined : 30).map((f) => (
                        <button
                          key={f.path}
                          className="changes-file"
                          onClick={() =>
                            show({
                              title: f.path,
                              sub: `${t.member} · ${hhmm(t.ended_at ?? t.started_at)} 这一轮`,
                              load: async () => (f.diffable ? (await api.runDiff(t.run, f.path)).text : null),
                              reveal: f.status !== "D" ? joinPath(cwd, f.path) : undefined,
                            })
                          }
                        >
                          <span className={`chg chg--${f.status === "?" ? "A" : f.status}`}>
                            {STATUS[f.status] ?? f.status}
                          </span>
                          <span className="changes-path">{f.path}</span>
                        </button>
                      ))}
                      {t.run !== focusRun && t.files.length > 30 && (
                        <button className="changes-file" onClick={() => actions.showChanges(true, t.run)}>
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
                  所有仓库都没有未提交的改动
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
                {r.files.length > 0 && <div className="changes-label">还没提交的</div>}
                {r.files.map((f) => (
                  <button
                    key={f.path}
                    className="changes-file"
                    onClick={() =>
                      show({
                        title: f.path,
                        sub: `${r.name} · 未提交`,
                        load: async () => (await api.diff(groupId, r.path, "working", f.path)).text,
                        reveal: f.status !== "D" ? joinPath(r.path, f.path) : undefined,
                      })
                    }
                  >
                    <span className={`chg chg--${f.status === "?" ? "A" : f.status}`}>
                      {STATUS[f.status] ?? f.status}
                    </span>
                    <span className="changes-path">{f.path}</span>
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
                  </button>
                )}
                {r.recent.length > 0 && (
                  <details className="changes-recent">
                    <summary>最近提交</summary>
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
    </div>
  );
}
