// The files a thread changed: those of its steps' worktrees, and of the steps already merged, whose worktree is
// gone, what the daemon saw of them when they were handed in.
import i18n from "../../i18n";
import { type Api, type ChangeRoot, type Proof, sibling } from "../../lib/api";
import { type OpenDiff } from "../changes/files";

export interface ChangedFile {
  path: string;
  /** git's letter; absent for a file only known from a merged step. */
  status?: string;
  added: number | null;
  removed: number | null;
  /** Other open threads that change it too. */
  also: number[];
  /** Where its diff is: a repository or worktree, and what to compare there. */
  from: { root: ChangeRoot; what: string }[];
}

const main = (roots: ChangeRoot[]) => roots.find((r) => r.kind === "repo");
const filesOf = (r: ChangeRoot) => r.changed ?? r.files;
const plus = (a: number | null, b: number | null | undefined) => (typeof b === "number" ? (a ?? 0) + b : a);

function gather(roots: ChangeRoot[], proofs: Proof[], all: ChangeRoot[], groupId: number): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  const add = (
    f: { path: string; status?: string; added?: number | null; removed?: number | null },
    from: ChangedFile["from"],
    also: number[],
  ) => {
    const had = files.get(f.path) ?? { path: f.path, added: null, removed: null, also: [], from: [] };
    files.set(f.path, {
      path: f.path,
      status: had.status ?? f.status,
      added: plus(had.added, f.added),
      removed: plus(had.removed, f.removed),
      also: [...new Set([...had.also, ...also])],
      from: [...had.from, ...from],
    });
  };
  for (const root of roots)
    for (const f of filesOf(root))
      add(
        f,
        [{ root, what: root.changed ? "changed" : "working" }],
        (root.shared?.find((x) => x.path === f.path)?.threads ?? []).map((id) => sibling(groupId, id)),
      );
  const repo = main(all);
  for (const p of proofs)
    for (const f of p.since?.files ?? [])
      add(f, repo ? p.since!.commits.map((c) => ({ root: repo, what: c.id })).reverse() : [], []);
  return [...files.values()];
}

/** What a thread changed. `proofs`: of its own steps. */
export function threadFiles(all: ChangeRoot[], proofs: Proof[], groupId: number, thread: number) {
  const roots = all.filter((r) => r.thread !== undefined && sibling(groupId, r.thread) === thread);
  const live = new Set(roots.filter((r) => filesOf(r).length).map((r) => r.card));
  return gather(
    roots,
    proofs.filter((p) => !live.has(p.card)),
    all,
    groupId,
  );
}

/** What one finished step changed; undefined where nothing says so. */
export function stepFiles(all: ChangeRoot[], proof: Proof | undefined, groupId: number, card: number) {
  if (proof?.since) return gather([], [proof], all, groupId);
  const root = all.find((r) => r.thread !== undefined && r.card === card && filesOf(r).length);
  return root && gather([root], [], all, groupId);
}

/** The diff of one file: of each place that changed it, one after the other. */
export function diffOf(api: Api, project: number, f: ChangedFile): OpenDiff {
  const [first] = f.from;
  return {
    key: f.path,
    title: () => f.path,
    sub: () =>
      f.from.every((x) => x.what === "working") ? i18n.t("changes:uncommittedSub", { repo: first.root.name }) : "",
    branch: first.root.branch || first.root.name,
    base: first.root.base,
    filePath: f.path,
    load: async () => {
      const texts = await Promise.all(f.from.map((x) => api.diff(project, x.root.path, x.what, f.path)));
      return texts
        .map((x) => x.text)
        .filter((x) => x.includes("diff --git") || f.from.length === 1)
        .join("\n");
    },
  };
}

/** Lines added and removed in all of them. */
export const totals = (files: ChangedFile[]) => ({
  added: files.reduce((n, f) => n + (f.added ?? 0), 0),
  removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
});
