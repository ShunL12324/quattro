import { canvasRanks, type Cell } from "./canvas-ranks";
import { measureMetaLines, readMetaFontMetrics, type TextMetrics } from "./canvas-text";
import type { FlatEdge, flatRoute, FlatRow, RouteArea } from "./flat-route";
import type { Job } from "./model";

type Route = ReturnType<typeof flatRoute>;
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface CanvasNode extends Box {
  index: number;
  row: FlatRow;
}

export interface CanvasLayoutOptions {
  /** Current Settings -> Appearance UI size (px); recomputes heights when changed without resizing the panel. */
  uiSize?: number;
  /** Exact rendered title per task (defaults to `job.title || job.says`). */
  titleFor?: (job: Job) => string;
  /** Exact rendered note per task (defaults to job fields without live runtime status). */
  noteFor?: (job: Job) => string;
}

const GAP = 8,
  PAD = 8,
  HEADER = 32,
  SLOT = 10,
  LINKED_ROW_GAP = 44;
const MIN_CARD = 104,
  MAX_CARD = 236,
  MAX_SINGLE_CARD = 360,
  TIGHT_CARD_WIDTH = 144;

function defaultTitle(job: Job): string {
  return job.title || job.says || "";
}

function defaultNote(job: Job): string {
  if (job.state === "ask" || job.state === "bad") return job.says || "";
  if (job.state === "run") return job.outcome || "";
  return job.outcome || "";
}

function cardHeight(row: FlatRow, width: number, metrics: TextMetrics, options?: CanvasLayoutOptions) {
  if (row.kind === "branch") return HEADER;
  const { job } = row;
  const line = metrics.lineHeight;
  const usable = Math.max(24, width - 18);
  const titleText = options?.titleFor ? options.titleFor(job) : defaultTitle(job);
  const titleLines = Math.max(1, measureMetaLines(titleText, usable, 3, 500, metrics));
  const title = line * titleLines;
  if (job.state === "done") return 16 + line + title;

  const hasHead = Boolean(job.who);
  const tight = width < TIGHT_CARD_WIDTH;
  const topRow = hasHead ? 46 + 6 + (tight ? line : 0) : 2 * line + 6;
  const noteText = options?.noteFor ? options.noteFor(job) : defaultNote(job);
  const noteLines = noteText ? measureMetaLines(noteText, usable, 2, 400, metrics) : 0;
  const note = noteLines > 0 ? 2 + line * noteLines : 0;
  const question = job.state === "ask" && job.askId !== null ? 34 : 0;
  const progress = job.checkpoints?.length ? 10 : 0;
  // 6px top + 6px bottom padding + 2px cushion for subpixel font rounding.
  return 14 + topRow + title + note + question + progress;
}

function extent(row: Cell[], minWidth: number) {
  return row.reduce((w, c) => w + (c.index === null ? SLOT : minWidth), Math.max(0, row.length - 1) * GAP);
}

function alignCenters(rows: Cell[][], width: number) {
  for (const row of rows) {
    const size = row.reduce((n, c) => n + c.width, (row.length - 1) * GAP);
    let x = (width - size) / 2;
    for (const c of row) {
      c.cx = x + c.width / 2;
      x += c.width + GAP;
    }
  }
  // Pull each row toward its neighbours with two bounds passes. Its order never changes.
  for (let pass = 0; pass < 4; pass++) {
    for (const row of pass % 2 ? [...rows].reverse() : rows) {
      let left = 0;
      for (const c of row) {
        const near = [...c.above, ...c.below];
        const target = near.length ? near.reduce((v, n) => v + n.cx, 0) / near.length : c.cx;
        c.cx = Math.max(left + c.width / 2, target);
        left = c.cx + c.width / 2 + GAP;
      }
      let right = width;
      for (let i = row.length - 1; i >= 0; i--) {
        const c = row[i];
        c.cx = Math.min(right - c.width / 2, c.cx);
        right = c.cx - c.width / 2 - GAP;
      }
    }
  }
}

function measure(
  route: Route,
  area: RouteArea,
  edges: FlatEdge[],
  available: number,
  metrics: TextMetrics,
  options?: CanvasLayoutOptions,
) {
  const columns = Math.max(1, Math.min(3, Math.floor((available - 2 * PAD + GAP) / (MIN_CARD + GAP))));
  const { rows, wires, lanes } = canvasRanks(area.members, edges, columns);
  const laneWidth = lanes ? lanes * 8 + PAD : 0;
  const inner = rows.reduce(
    (w, row) => Math.max(w, extent(row, MIN_CARD)),
    Math.max(1, available - 2 * PAD - laneWidth),
  );
  const maxCard = area.kind === "standalone" && area.members.length === 1 ? MAX_SINGLE_CARD : MAX_CARD;
  for (const row of rows) {
    const cards = row.filter((c) => c.index !== null).length;
    const share = (inner - (row.length - cards) * SLOT - (row.length - 1) * GAP) / Math.max(1, cards);
    for (const c of row) {
      c.width = c.index === null ? SLOT : Math.min(maxCard, Math.floor(share));
      c.height = c.index === null ? 0 : cardHeight(route.rows[c.index], c.width, metrics, options);
    }
  }
  alignCenters(rows, inner);
  const rowGap = area.kind === "standalone" ? GAP : LINKED_ROW_GAP;
  let y = area.headerIndex === null ? PAD : HEADER + GAP;
  if (lanes) y += 20;
  for (const row of rows) {
    const h = row.reduce((n, c) => Math.max(n, c.height), 0);
    for (const c of row) {
      c.roof = y;
      c.floor = y + h;
      const cellRow = c.index === null ? null : route.rows[c.index];
      const bottomAlign = area.kind !== "standalone" && cellRow?.kind === "task" && cellRow.job.state === "done";
      c.top = bottomAlign ? y + h - c.height : y;
    }
    y += h + rowGap;
  }
  if (rows.length) y += PAD - rowGap;
  else y = HEADER;
  return { rows, wires, inner, width: inner + laneWidth + PAD * 2, height: y + (lanes ? 20 : 0) };
}

function curve(stops: Cell[], x: number, y: number, outerX: number | null) {
  const a = stops[0],
    b = stops[stops.length - 1];
  const sx = x + a.cx,
    tx = x + b.cx;
  const startY = y + a.top + a.height;
  const exit = y + a.floor;
  let path = startY < exit ? `M${sx} ${startY} V${exit}` : `M${sx} ${startY}`;
  if (outerX !== null) {
    const entry = y + b.roof;
    // Turn below the source tier and above the target, even for a backwards edge.
    const outY = exit + 14,
      inY = entry - 14;
    const direction = Math.sign(inY - outY);
    path +=
      ` C${sx} ${outY} ${outerX} ${exit} ${outerX} ${outY}` +
      ` V${inY - direction * 2} C${outerX} ${inY} ${tx} ${inY} ${tx} ${entry}`;
    if (b.top > b.roof) path += ` V${y + b.top}`;
    return path;
  }
  for (let i = 1; i < stops.length; i++) {
    const prev = stops[i - 1],
      next = stops[i];
    const mid = y + (prev.floor + next.roof) / 2;
    path += ` C${x + prev.cx} ${mid} ${x + next.cx} ${mid} ${x + next.cx} ${y + next.roof}`;
    if (next.index === null) path += ` V${y + next.floor}`;
    else if (next.top > next.roof) path += ` V${y + next.top}`;
  }
  return path;
}

function slim(area: RouteArea, edges: FlatEdge[]) {
  if (area.kind !== "linked" || !area.members.length) return false;
  const incoming = new Set<number>(),
    outgoing = new Set<number>();
  for (const { from, to } of edges) {
    if (outgoing.has(from) || incoming.has(to)) return false;
    outgoing.add(from);
    incoming.add(to);
  }
  return true;
}

/** Positions, group bounds and curves all use the same unscaled canvas coordinates. */
export function canvasLayout(route: Route, panelWidth: number, options?: CanvasLayoutOptions) {
  const metrics = readMetaFontMetrics(options?.uiSize);
  const panel = Math.max(MIN_CARD + 4 * PAD, Number.isFinite(panelWidth) ? Math.floor(panelWidth) : 0);
  const room = panel - 2 * PAD;
  const nodes: CanvasNode[] = [],
    paths = new Map<FlatEdge, string>();
  const areas: (RouteArea & Box)[] = [];
  const incoming = new Map<number, FlatEdge[]>();
  for (const e of route.edges) {
    const list = incoming.get(e.to);
    if (list) list.push(e);
    else incoming.set(e.to, [e]);
  }
  const groups = route.areas.map((area) => {
    const edges = area.members.flatMap((i) => incoming.get(i) ?? []);
    return { area, edges, slim: slim(area, edges) };
  });
  let y = PAD,
    width = panel;
  for (let i = 0; i < groups.length; i++) {
    const first = groups[i],
      next = groups[i + 1];
    const pair =
      room >= 540 &&
      next &&
      first.slim !== next.slim &&
      [first, next].every((g) => g.area.kind === "linked" && g.area.members.length);
    const shelf = pair ? [first, groups[++i]] : [first];
    let x = PAD,
      height = 0;
    for (const g of shelf) {
      const narrow = Math.floor((room - GAP) / 3);
      const available = !pair ? room : g.slim ? narrow : room - GAP - narrow;
      const box = measure(route, g.area, g.edges, available, metrics, options);
      const { headerIndex } = g.area;
      if (headerIndex !== null) {
        nodes[headerIndex] = {
          row: route.rows[headerIndex],
          index: headerIndex,
          x,
          y,
          width: box.width,
          height: HEADER,
        };
      }
      for (const row of box.rows)
        for (const c of row) {
          if (c.index === null) continue;
          nodes[c.index] = {
            row: route.rows[c.index],
            index: c.index,
            x: x + PAD + c.cx - c.width / 2,
            y: y + c.top,
            width: c.width,
            height: c.height,
          };
        }
      for (const { edge, stops, lane } of box.wires) {
        paths.set(edge, curve(stops, x + PAD, y, lane === null ? null : x + PAD + box.inner + PAD + lane * 8));
      }
      areas.push({ ...g.area, x, y, width: box.width, height: box.height });
      height = Math.max(height, box.height);
      x += box.width + GAP;
    }
    width = Math.max(width, x - GAP + PAD);
    y += height + GAP;
  }
  return {
    width,
    height: Math.max(PAD * 2, y),
    nodes,
    areas,
    edges: route.edges.map((edge) => ({ ...edge, path: paths.get(edge)! })),
  };
}
