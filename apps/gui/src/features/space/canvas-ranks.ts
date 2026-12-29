import type { FlatEdge } from "./flat-route";

export interface Cell {
  index: number | null;
  rank: number;
  position: number;
  above: Cell[];
  below: Cell[];
  width: number;
  height: number;
  cx: number;
  roof: number;
  top: number;
  floor: number;
}

function cell(index: number | null, rank: number): Cell {
  return { index, rank, position: 0, above: [], below: [], width: 0, height: 0, cx: 0, roof: 0, top: 0, floor: 0 };
}

/** At most three cards on a tier. Work beyond that stays on the canvas below. */
function taskRanks(members: number[], edges: FlatEdge[], columns: number) {
  const before = new Map(members.map((i) => [i, [] as number[]]));
  const after = new Map(members.map((i) => [i, [] as number[]]));
  for (const e of edges) {
    before.get(e.to)!.push(e.from);
    after.get(e.from)!.push(e.to);
  }
  const cells = new Map<number, Cell>();
  const used: number[] = [];
  let firstFree = 0;
  for (const i of members) {
    let r = firstFree;
    for (const p of before.get(i)!) {
      const from = cells.get(p);
      if (from) r = Math.max(r, from.rank + 1);
    }
    while (used[r] === columns) r++;
    cells.set(i, cell(i, r));
    used[r] = (used[r] ?? 0) + 1;
    while (used[firstFree] === columns) firstFree++;
  }
  // A late prerequisite can start immediately above its first consumer.
  for (const [i, c] of cells) {
    if (before.get(i)!.length || !after.get(i)!.length) continue;
    let dest = after.get(i)!.reduce((r, j) => Math.min(r, cells.get(j)!.rank - 1), Infinity);
    while (dest > c.rank && used[dest] === columns) dest--;
    if (dest <= c.rank) continue;
    used[c.rank]--;
    c.rank = dest;
    used[dest]++;
  }
  return { cells, rows: used.map(() => [] as Cell[]) };
}

interface Wire {
  edge: FlatEdge;
  stops: Cell[];
  lane: number | null;
}

function link(a: Cell, b: Cell) {
  a.below.push(b);
  b.above.push(a);
}

function positions(rows: Cell[][]) {
  for (const row of rows)
    row.forEach((c, i) => {
      c.position = (i + 0.5) / row.length;
    });
}

function orderRows(rows: Cell[][]) {
  positions(rows);
  const reversed = [...rows].reverse();
  for (let pass = 0; pass < 4; pass++) {
    const down = pass % 2 === 0;
    for (const row of down ? rows : reversed) {
      const scores = new Map<Cell, number>();
      for (const c of row) {
        const neighbors = down ? c.above : c.below;
        scores.set(c, neighbors.length ? neighbors.reduce((v, n) => v + n.position, 0) / neighbors.length : c.position);
      }
      row.sort((a, b) => scores.get(a)! - scores.get(b)!);
      row.forEach((c, i) => {
        c.position = (i + 0.5) / row.length;
      });
    }
  }
}

export function canvasRanks(members: number[], edges: FlatEdge[], columns: number) {
  const { cells, rows } = taskRanks(members, edges, columns);
  for (const c of cells.values()) rows[c.rank].push(c);
  const wires: Wire[] = [];
  let lanes = 0;
  // Limit virtual cells on unusually dense imported plans. Excess links and cycle
  // returns have a dedicated outer lane within this group, clear of every card.
  let remaining = Math.max(256, 8 * (members.length + edges.length));
  for (const edge of edges) {
    const a = cells.get(edge.from)!,
      b = cells.get(edge.to)!;
    const span = b.rank - a.rank - 1;
    if (span < 0 || span > remaining) {
      wires.push({ edge, stops: [a, b], lane: lanes++ });
      continue;
    }
    remaining -= span;
    const stops = [a];
    for (let r = a.rank + 1; r < b.rank; r++) {
      const slot = cell(null, r);
      rows[r].push(slot);
      link(stops[stops.length - 1], slot);
      stops.push(slot);
    }
    link(stops[stops.length - 1], b);
    wires.push({ edge, stops: [...stops, b], lane: null });
  }
  orderRows(rows);
  return { rows, wires, lanes };
}
