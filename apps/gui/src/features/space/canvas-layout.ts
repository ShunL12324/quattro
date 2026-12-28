import type { FlatEdge, flatRoute, FlatRow } from "./flat-route";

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

interface Block {
  index: number;
  members: number[];
  header?: number;
  parents: Set<Block>;
  children: Set<Block>;
  rank: number;
  position: number;
}

const GAP = 10;
const PAD = 8;
const HEADER = 28;
const PORT = 6;

// Only a strictly sequential part of an open finished branch reads left to right.
// A fork or a transitive link always gets its own space between ranks.
function makeBlocks(route: Route, capacity: number) {
  const blocks: Block[] = [];
  const at: Block[] = [];
  const incoming = route.rows.map(() => [] as number[]);
  const outgoing = route.rows.map(() => 0);
  for (const edge of route.edges) {
    incoming[edge.to].push(edge.from);
    outgoing[edge.from]++;
  }
  let header: number | undefined;
  let remaining = 0;
  for (const [i, row] of route.rows.entries()) {
    if (row.kind === "branch" && !row.folded) {
      header = i;
      remaining = row.ids.length;
      continue;
    }
    const prior = at[i - 1];
    const consecutive = incoming[i].length === 1 && incoming[i][0] === i - 1 && outgoing[i - 1] === 1;
    if (remaining > 0 && header === undefined && prior && consecutive && prior.members.length < capacity) {
      prior.members.push(i);
      at[i] = prior;
    } else {
      const block: Block = {
        index: blocks.length,
        members: [i],
        header,
        parents: new Set(),
        children: new Set(),
        rank: 0,
        position: 0,
      };
      blocks.push(block);
      at[i] = block;
      if (header !== undefined) at[header] = block;
      header = undefined;
    }
    remaining--;
  }
  for (const { from, to } of route.edges) {
    const start = at[from],
      end = at[to];
    if (start !== end) {
      start.children.add(end);
      end.parents.add(start);
    }
  }
  return { blocks, at };
}

function align(rank: Block[], direction: "parents" | "children") {
  const scores = new Map<Block, number>();
  for (const block of rank) {
    const others = [...block[direction]];
    const total = others.reduce((sum, other) => sum + other.position, 0);
    scores.set(block, others.length ? total / others.length : block.position);
  }
  rank.sort((a, b) => scores.get(a)! - scores.get(b)! || a.position - b.position);
  rank.forEach((block, i) => {
    block.position = (i + 0.5) / rank.length;
  });
}

function ranksFor(blocks: Block[], columns: number) {
  const ranks: Block[][] = [];
  const isolated: Block[] = [];
  for (const block of blocks) {
    if (!block.parents.size && !block.children.size) {
      isolated.push(block);
      continue;
    }
    // flatRoute is topological for acyclic data. For a stored cycle, earlier ranks
    // stay put and the backwards dependency passes around the outside of the map.
    for (const p of block.parents) if (p.index < block.index) block.rank = Math.max(block.rank, p.rank + 1);
    (ranks[block.rank] ??= []).push(block);
  }
  for (const rank of ranks) align(rank, "parents");
  for (const rank of [...ranks].reverse()) align(rank, "children");
  for (let i = 0; i < isolated.length; i += columns) {
    const rank = isolated.slice(i, i + columns);
    for (const block of rank) block.rank = ranks.length;
    ranks.push(rank);
  }
  return ranks;
}

function taskSize(row: FlatRow, available: number, wide: boolean, compact: boolean) {
  if (row.kind === "branch") return { width: Math.min(210, Math.max(108, available)), height: 34 };
  if (compact) return { width: Math.min(110, Math.max(70, available)), height: 38 };
  const active = row.job.who && (row.job.state === "ask" || row.job.state === "bad" || row.job.state === "run");
  return {
    width: Math.min(wide ? 212 : 186, Math.max(105, available)),
    height: active ? (wide ? 132 : 118) : wide ? 54 : 50,
  };
}

function measure(rank: Block[], rows: FlatRow[], available: number, wide: boolean) {
  const count = rank.reduce((sum, b) => sum + b.members.length, 0);
  const share = Math.floor((available - (count - 1) * GAP) / count);
  const items = rank.map((block) => {
    const sizes = block.members.map((i) => taskSize(rows[i], share, wide, block.members.length > 1));
    const width = sizes.reduce((sum, s) => sum + s.width, 0) + (sizes.length - 1) * GAP;
    return { block, sizes, width };
  });
  const width = items.reduce((sum, item) => sum + item.width, 0) + (items.length - 1) * GAP;
  const header = rank.some((b) => b.header !== undefined) ? HEADER + 4 : 0;
  const height = header + Math.max(...items.map((item) => Math.max(...item.sizes.map((s) => s.height))));
  return { items, width, header, height };
}

function placeRanks(route: Route, ranks: Block[][], panelWidth: number, gaps: number[]) {
  const bands = ranks.map((rank) => measure(rank, route.rows, panelWidth - 2 * PAD, panelWidth >= 460));
  const width = Math.max(panelWidth, ...bands.map((b) => b.width + 2 * PAD));
  let y = PAD + gaps[0];
  const nodes: CanvasNode[] = [];
  const tops: number[] = [],
    bottoms: number[] = [];
  for (const [rank, band] of bands.entries()) {
    tops.push(y);
    let x = (width - band.width) / 2;
    for (const { block, sizes, width: groupWidth } of band.items) {
      if (block.header !== undefined) {
        const index = block.header;
        nodes[index] = { row: route.rows[index], index, x, y, width: groupWidth, height: HEADER };
      }
      for (const [k, index] of block.members.entries()) {
        nodes[index] = { row: route.rows[index], index, x, y: y + band.header, ...sizes[k] };
        x += sizes[k].width + GAP;
      }
    }
    y += band.height;
    bottoms.push(y);
    y += gaps[rank + 1] + 18;
  }
  return {
    nodes,
    tops,
    bottoms,
    width,
    height: bands.length ? bottoms[bands.length - 1] + gaps[bands.length] + PAD : 2 * PAD,
  };
}

type Placement = ReturnType<typeof placeRanks>;

function gutters(route: Route, at: Block[], levels: number) {
  const turns = Array<number>(levels + 1).fill(0);
  const outside = new Map<FlatEdge, { exit: number; entry: number; lane: number }>();
  for (const edge of route.edges) {
    const from = at[edge.from],
      to = at[edge.to];
    if (from === to || to.rank === from.rank + 1) continue;
    const exit = ++turns[from.rank + 1];
    const entry = ++turns[to.rank];
    outside.set(edge, { exit, entry, lane: outside.size });
  }
  return { outside, gaps: turns.map((n) => (n ? (n + 1) * 4 : 0)) };
}

function ports(edges: FlatEdge[], nodes: CanvasNode[], outgoing: boolean) {
  const groups = nodes.map(() => [] as FlatEdge[]);
  const key = outgoing ? "from" : "to",
    opposite = outgoing ? "to" : "from";
  for (const edge of edges) groups[edge[key]].push(edge);
  const positions = new Map<FlatEdge, number>();
  for (const [i, group] of groups.entries()) {
    group.sort((a, b) => nodes[a[opposite]].x - nodes[b[opposite]].x || a[opposite] - b[opposite]);
    const node = nodes[i];
    const spacing = Math.min(12, (node.width - 2 * PORT) / Math.max(1, group.length));
    group.forEach((edge, k) => positions.set(edge, node.x + node.width / 2 + (k - (group.length - 1) / 2) * spacing));
  }
  return positions;
}

function edgePaths(route: Route, at: Block[], place: Placement, tracks: ReturnType<typeof gutters>) {
  const { nodes, bottoms, tops } = place;
  const exits = ports(route.edges, nodes, true),
    entries = ports(route.edges, nodes, false);
  return route.edges.map((edge) => {
    const a = nodes[edge.from],
      b = nodes[edge.to];
    const from = at[a.index],
      to = at[b.index];
    const midY = b.y + b.height / 2;
    if (from === to) return { ...edge, path: `M${a.x + a.width} ${a.y + a.height / 2} H${b.x}` };
    const sx = exits.get(edge)!;
    const side = to.header !== undefined;
    const tx = side ? b.x - PORT : entries.get(edge)!;
    const dy = tops[to.rank] - 4;
    let path = `M${sx} ${a.y + a.height} V${bottoms[from.rank] + 4}`;
    const detour = tracks.outside.get(edge);
    if (detour) {
      const lane = place.width + detour.lane * 5;
      const lower = bottoms[from.rank] + 4 + detour.exit * 4;
      const upper = tops[to.rank] - 4 - detour.entry * 4;
      path += ` V${lower} H${lane} V${upper} H${tx}`;
    } else {
      path += ` L${tx} ${dy}`;
    }
    path += side ? ` V${midY} H${b.x}` : ` V${b.y}`;
    return { ...edge, path };
  });
}

/** World coordinates at scale 1. Row indexes are identical to flatRoute, including an open branch's fold control. */
export function canvasLayout(route: Route, panelWidth: number) {
  const width = Number.isFinite(panelWidth) ? Math.max(1, Math.floor(panelWidth)) : 1;
  const columns = Math.max(1, Math.floor((width - 2 * PAD + GAP) / (105 + GAP)));
  const capacity = Math.max(2, Math.min(6, Math.floor((width - 2 * PAD + GAP) / (70 + GAP))));
  const { blocks, at } = makeBlocks(route, capacity);
  const ranks = ranksFor(blocks, columns);
  const tracks = gutters(route, at, ranks.length);
  const place = placeRanks(route, ranks, width, tracks.gaps);
  const edges = edgePaths(route, at, place, tracks);
  return { width: place.width + tracks.outside.size * 5, height: place.height, nodes: place.nodes, edges };
}
