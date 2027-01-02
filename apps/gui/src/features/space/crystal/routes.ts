// The lines of the crystal map: from each task to those that wait for it, and the last ones to the goal.
import type { Job } from "../../work/model";
import { isLive } from "../task-graph";
import type { Cell, Grid } from "./grid";
import { BLOCK, type Flat, FLOOR, lastOf, type Point, RAMP, type Route, type Tier, TOWER } from "./measures";

const LIFT: Record<Route["state"], number> = { todo: 0.012, done: 0.016, now: 0.02 };
// ---- Lines

export interface Spot {
  cell: Cell;
  x: number;
  z: number;
  width: number;
}
export interface Ground {
  tiers: Tier[];
  x0: number;
  x1: number;
}

/** A way on the ground with the height of what it lies on: from one platform to the next it goes straight. */
function draped(way: readonly Flat[], { tiers }: Ground, state: Route["state"]): Point[] {
  const lift = LIFT[state];
  const inside = (z: number) => tiers.find((tier) => z >= tier.z0 - 1e-6 && z <= tier.z1 + 1e-6);
  const out: Point[] = [];
  const add = (x: number, y: number, z: number) => {
    const last: Point | undefined = lastOf(out);
    if (!last || Math.hypot(last[0] - x, last[1] - y, last[2] - z) > 1e-4) out.push([x, y, z]);
  };
  way.forEach(([x, z], i) => {
    const before = way[i - 1];
    if (before && before[1] !== z) {
      const down = z > before[1];
      const [low, high] = down ? [before[1], z] : [z, before[1]];
      const edges = tiers.flatMap((tier) => [
        { at: tier.z0, top: tier.top },
        { at: tier.z1, top: tier.top },
      ]);
      for (const { at, top } of edges
        .filter((edge) => edge.at > low && edge.at < high)
        .sort((a, b) => (down ? a.at - b.at : b.at - a.at)))
        add(x, top + lift, at);
    }
    add(x, (inside(z)?.top ?? FLOOR) + lift, z);
  });
  return out;
}

function stateOfRoute(from: Job | null, to: Job | null): Route["state"] {
  if (from && from.state !== "done") return "todo";
  if (!to || to.state === "done") return "done";
  return isLive(to) ? "now" : "todo";
}

/** The ways between the tasks of a wide map: along the row, and across between two columns. */
export function wideRoutes(spots: Map<number, Spot>, grid: Grid, ground: Ground, goal: Flat): Route[] {
  const all = [...spots.values()];
  const taken = (at: Spot, x0: number, x1: number) =>
    all.some((o) => o.z === at.z && o !== at && o.x + o.width / 2 > x0 && o.x - o.width / 2 < x1);
  const routes: Route[] = [];
  const add = (id: string, points: Point[], state: Route["state"]) => routes.push({ id, points, state });
  const out = ({ x, width }: Spot) => x + width / 2;
  const into = ({ x, width }: Spot) => x - width / 2;
  const gapBefore = (spot: Spot) => spot.x - BLOCK.width / 2 - 0.34;
  const gapAfter = (spot: Spot) => spot.x + BLOCK.width / 2 + 0.34;
  const lane = (spot: Spot) => spot.z + 0.52;

  const needed = new Set<number>();
  for (const spot of all) {
    for (const id of grid.needs.get(spot.cell.job.id)!) {
      const from = spots.get(id)!;
      needed.add(id);
      const state = stateOfRoute(from.cell.job, spot.cell.job);
      const turn = gapBefore(spot);
      const way: Flat[] = [[out(from), from.z]];
      if (taken(from, out(from), turn))
        way.push([gapAfter(from), from.z], [gapAfter(from), lane(from)], [turn, lane(from)]);
      else way.push([turn, from.z]);
      way.push([turn, spot.z], [into(spot), spot.z]);
      add(`${id}-${spot.cell.job.id}`, draped(way, ground, state), state);
    }
  }

  const top = (spot: Spot) => ground.tiers[spot.cell.tier].top;
  const isOrdered = ({ cell }: Spot) => needed.has(cell.job.id) || grid.needs.get(cell.job.id)!.length > 0;
  const [collectIn, collectOut] = [ground.x0 - RAMP - 0.35, ground.x1 + RAMP + 0.35];
  const starts = all.filter(
    (spot) => isOrdered(spot) && !grid.needs.get(spot.cell.job.id)!.length && !taken(spot, ground.x0, into(spot)),
  );
  // (one alone leads straight in; several part from one place)
  const begin = starts.length === 1 ? starts[0].z : goal[1];
  for (const spot of starts) {
    const { job } = spot.cell;
    const state = stateOfRoute(null, job);
    const y = LIFT[state];
    add(
      `start-${job.id}`,
      [
        [collectIn - 0.8, FLOOR + y, begin],
        [collectIn, FLOOR + y, begin],
        [collectIn, FLOOR + y, spot.z],
        [ground.x0 - RAMP, FLOOR + y, spot.z],
        [ground.x0, top(spot) + y, spot.z],
        [into(spot), top(spot) + y, spot.z],
      ],
      state,
    );
  }
  const leave = (id: string, way: Flat[], height: number, state: Route["state"]) => {
    const [y, z] = [LIFT[state], lastOf(way)[1]];
    add(
      id,
      [
        ...way.map(([x, at]): Point => [x, height + y, at]),
        [ground.x1, height + y, z],
        [ground.x1 + RAMP, FLOOR + y, z],
        [collectOut, FLOOR + y, z],
        [collectOut, FLOOR + y, goal[1]],
        [goal[0] - TOWER.width / 2, FLOOR + y, goal[1]],
      ],
      state,
    );
  };
  const joined = new Set<number>();
  for (const spot of all) {
    const { job, tier } = spot.cell;
    if (!isOrdered(spot) || needed.has(job.id)) continue;
    joined.add(tier);
    const way: Flat[] = [[out(spot), spot.z]];
    if (taken(spot, out(spot), ground.x1)) way.push([gapAfter(spot), spot.z], [gapAfter(spot), lane(spot)]);
    leave(`${job.id}-goal`, way, top(spot), stateOfRoute(job, null));
  }
  // tasks in no order are not joined with each other: their platform is what leads to the goal
  ground.tiers.forEach((tier, i) => {
    const inTier = all.filter((spot) => spot.cell.tier === i);
    if (joined.has(i) || inTier.some((spot) => needed.has(spot.cell.job.id))) return;
    if (inTier.length === 1) {
      const [only] = inTier;
      return leave(`${tier.id}-goal`, [[out(only), only.z]], tier.top, stateOfRoute(only.cell.job, null));
    }
    const done = grid.tiers[i].jobs.every((job) => job.state === "done");
    leave(`${tier.id}-goal`, [[ground.x1 - 0.2, inTier[0].z]], tier.top, done ? "done" : "todo");
  });
  return routes;
}

/** The ways of a narrow map: down beside the blocks, like the lines of a tree of folders. */
export function narrowRoutes(spots: Map<number, Spot>, grid: Grid, ground: Ground): Route[] {
  const routes: Route[] = [];
  for (const spot of spots.values()) {
    for (const id of grid.needs.get(spot.cell.job.id)!) {
      const from = spots.get(id)!;
      const state = stateOfRoute(from.cell.job, spot.cell.job);
      // (the gutter at the left of the right one of the two)
      const gutter = Math.max(from.x - from.width / 2, spot.x - spot.width / 2) - 0.3;
      const side = (at: Spot) => (at.x > gutter ? at.x - at.width / 2 : at.x + at.width / 2);
      const way: Flat[] = [
        [side(from), from.z],
        [gutter, from.z],
        [gutter, spot.z],
        [side(spot), spot.z],
      ];
      routes.push({ id: `${id}-${spot.cell.job.id}`, points: draped(way, ground, state), state });
    }
  }
  return routes;
}
