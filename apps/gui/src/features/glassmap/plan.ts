// Which card stands in which row, and which line goes where: from the tasks and what each needs, without any size.
import type { MapTask, TaskState } from "./contract";

/** A task by its number, the finished ones folded to one line, the far ones folded to one line, or the goal. */
export type NodeId = number | "done" | "later" | "goal";
export interface Row {
  kind: "done" | "open" | "later" | "fold" | "goal";
  ids: NodeId[];
}
export interface PlanLink {
  from: NodeId;
  to: NodeId;
  /** Between finished tasks: quieter. */
  past: boolean;
}
export interface Plan {
  rows: Row[];
  links: PlanLink[];
  /** How many finished ones there are, and how many far ones, shown or not. */
  done: number;
  far: number;
}
export interface Unfolded {
  done: boolean;
  later: boolean;
}

/** So many rows of tasks that have not begun are shown at once. */
const LATER_ROWS = 2;
const FIRST: Record<TaskState, number> = { waiting: 0, failed: 1, stuck: 2, running: 3, later: 4, done: 5 };

/** What every task needs, in an order in which it comes after all of that. A circle is cut where it is found. */
function sorted(tasks: readonly MapTask[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const needs = new Map<number, number[]>();
  const order: MapTask[] = [];
  const open = new Set<number>();
  const visit = (task: MapTask) => {
    if (needs.has(task.id) || open.has(task.id)) return;
    open.add(task.id);
    const before = [...new Set(task.after)].filter((id) => id !== task.id && byId.has(id));
    for (const id of before) visit(byId.get(id)!);
    needs.set(
      task.id,
      before.filter((id) => needs.has(id)),
    );
    open.delete(task.id);
    order.push(task);
  };
  for (const task of [...tasks].sort((a, b) => a.id - b.id)) visit(task);
  return { needs, order };
}

/** Without what one of the others already needs: a line is drawn once. */
function reduced(needs: Map<number, number[]>, order: readonly MapTask[]) {
  const all = new Map<number, Set<number>>();
  for (const { id } of order) all.set(id, new Set(needs.get(id)!.flatMap((n) => [n, ...all.get(n)!])));
  return new Map(
    order.map(({ id }) => {
      const own = needs.get(id)!;
      return [id, own.filter((n) => !own.some((m) => m !== n && all.get(m)!.has(n)))];
    }),
  );
}

/** Each task in the first row that has room, below all it needs; who comes first in `tasks` is first to choose. */
function inRows(tasks: readonly MapTask[], needs: Map<number, number[]>, columns: number): number[][] {
  const rows: number[][] = [];
  const at = new Map<number, number>();
  const here = new Set(tasks.map(({ id }) => id));
  const put = (id: number) => {
    if (at.has(id)) return;
    for (const n of needs.get(id)!) if (here.has(n)) put(n);
    let row = 1 + Math.max(-1, ...needs.get(id)!.map((n) => at.get(n) ?? -1));
    while ((rows[row]?.length ?? 0) >= columns) row++;
    while (rows.length <= row) rows.push([]);
    rows[row].push(id);
    at.set(id, row);
  };
  for (const { id } of tasks) put(id);
  return rows;
}

/** Each finished task above those that it led to, as far as the order goes: fewer lines cross. */
function above(rows: number[][], next: readonly number[], needs: ReadonlyMap<number, number[]>): number[][] {
  let below = next;
  return rows
    .reverse()
    .map((row) => {
      const middle = (row.length - 1) / 2;
      const want = new Map(
        row.map((id, i) => {
          const led = below.flatMap((b, at) => (needs.get(b)!.includes(id) ? [at - (below.length - 1) / 2] : []));
          return [id, led.length ? led.reduce((a, b) => a + b, 0) / led.length : i - middle] as const;
        }),
      );
      return (below = [...row].sort((a, b) => want.get(a)! - want.get(b)!));
    })
    .reverse();
}

const ofState = (kind: Row["kind"], rows: number[][]): Row[] => rows.map((ids) => ({ kind, ids }));

export function planOf(tasks: readonly MapTask[], goal: boolean, columns: number, unfolded: Unfolded): Plan {
  const { needs: every, order } = sorted(tasks);
  const needs = reduced(every, order);
  const done = order.filter((t) => t.state === "done");
  const later = order.filter((t) => t.state === "later");
  const open = order.filter((t) => t.state !== "done" && t.state !== "later");
  // (the urgent ones first, each still after what it needs)
  const urgent = [...open].sort((a, b) => FIRST[a.state] - FIRST[b.state]);
  const openRows = inRows(urgent, needs, columns);
  const laterRows = inRows(later, needs, columns);

  const near = laterRows.slice(0, LATER_ROWS);
  const far = laterRows.slice(LATER_ROWS).flat().length;
  // (one task alone is not folded: the line would take its room)
  const folds = far > 1;
  const shown = folds && !unfolded.later ? near : laterRows;

  const rows: Row[] = [];
  if (done.length) rows.push({ kind: "fold", ids: ["done"] });
  if (unfolded.done) rows.push(...ofState("done", above(inRows(done, needs, columns), openRows[0] ?? [], needs)));
  rows.push(...ofState("open", openRows), ...ofState("later", shown));
  if (folds) rows.push({ kind: "fold", ids: ["later"] });
  if (goal) rows.push({ kind: "goal", ids: ["goal"] });
  return { rows, links: linksOf(rows, needs, unfolded.done), done: done.length, far: folds ? far : 0 };
}

function linksOf(rows: readonly Row[], needs: Map<number, number[]>, doneShown: boolean): Plan["links"] {
  const links: PlanLink[] = [];
  const kindOf = new Map(rows.flatMap((row) => row.ids.map((id) => [id, row.kind] as const)));
  const rowOf = new Map(rows.flatMap((row, i) => row.ids.map((id) => [id, i] as const)));
  const first = rows.find((row) => row.kind !== "done" && row.ids[0] !== "done");
  const leads = new Set<NodeId>();
  const link = (from: NodeId, to: NodeId) => {
    links.push({ from, to, past: kindOf.get(from) === "done" && kindOf.get(to) === "done" });
    leads.add(from);
  };
  for (const [row, { ids, kind }] of rows.entries())
    for (const id of ids) {
      if (typeof id !== "number") continue;
      for (const need of needs.get(id)!) {
        // (somebody began before what they need was finished: no line goes upwards)
        const before = rowOf.get(need)! < row ? kindOf.get(need) : undefined;
        // (what was finished long ago leads only to what came next: the lines through the whole map tell nobody anything)
        if (before && (before !== "done" || kind === "done" || first?.ids.includes(id))) link(need, id);
      }
      if (!doneShown && kindOf.has("done") && first?.ids.includes(id)) link("done", id);
    }
  links.push(...linksToEnd(rows, kindOf, leads, doneShown));
  return links;
}

/** What leads to no other task leads to what is folded below, or to the goal. */
function linksToEnd(
  rows: readonly Row[],
  kindOf: ReadonlyMap<NodeId, Row["kind"]>,
  leads: ReadonlySet<NodeId>,
  doneShown: boolean,
): PlanLink[] {
  const links: PlanLink[] = [];
  const link = (from: NodeId, to: NodeId) => links.push({ from, to, past: false });
  const end = rows[rows.length - 1]?.ids[0];
  const ends = kindOf.has("later") ? "later" : end === "goal" ? "goal" : undefined;
  if (!ends) return links;
  const open = rows.some((row) => row.kind === "open" || row.kind === "later");
  for (const { ids, kind } of rows)
    for (const id of ids) if (typeof id === "number" && !leads.has(id) && (kind !== "done" || !open)) link(id, ends);
  if (ends === "later" && end === "goal") link("later", "goal");
  if (ends === "goal" && !open && !doneShown && kindOf.has("done")) link("done", "goal");
  return links;
}
