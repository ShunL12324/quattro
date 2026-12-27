// Pure topological lane layout for the git commit graph (apps/gui/src/features/graph).
// Assigns each commit a column + color index and produces row-local vertical/bezier segments that
// connect seamlessly from row i bottom (y = H) to row i+1 top (y = 0).
import type { GraphCommit } from "../../lib/api";

export const LANE_COLORS = 6;

interface GraphSegment {
  /** pass: full top→bottom vertical; in: top→mid into commit; out: mid→bottom from commit. */
  kind: "pass" | "in" | "out";
  fromCol: number;
  toCol: number;
  color: number;
}

export interface RowLayout {
  col: number;
  color: number;
  isMerge: boolean;
  segments: GraphSegment[];
}

export interface GraphLayout {
  rows: RowLayout[];
  maxCols: number;
}

interface LaneSlot {
  sha: string;
  color: number;
}

interface LayoutState {
  lanes: (LaneSlot | null)[];
  nextColor: number;
}

function allocLane(lanes: (LaneSlot | null)[], slot: LaneSlot): number {
  const free = lanes.indexOf(null);
  if (free >= 0) {
    lanes[free] = slot;
    return free;
  }
  lanes.push(slot);
  return lanes.length - 1;
}

function placeCommit(
  state: LayoutState,
  commit: GraphCommit,
  segments: GraphSegment[],
): { col: number; color: number; matchSet: Set<number> } {
  const { lanes } = state;
  // 1. Find every active lane currently pointing to this commit.
  const matches: number[] = [];
  for (let i = 0; i < lanes.length; i++) {
    if (lanes[i]?.sha === commit.sha) matches.push(i);
  }
  const matchSet = new Set(matches);

  if (matches.length > 0) {
    const col = matches[0];
    const color = lanes[col]!.color;
    segments.push({ kind: "in", fromCol: col, toCol: col, color });
    // Secondary matching lanes converge into this commit and are freed.
    for (let m = 1; m < matches.length; m++) {
      const from = matches[m];
      segments.push({ kind: "in", fromCol: from, toCol: col, color: lanes[from]!.color });
      lanes[from] = null;
    }
    return { col, color, matchSet };
  }

  // New branch tip (not yet referenced by any child above).
  const preferZero = !!commit.is_head && (lanes.length === 0 || lanes[0] === null);
  const color = preferZero ? 0 : state.nextColor++ % LANE_COLORS;
  if (preferZero && state.nextColor === 0) state.nextColor = 1;
  if (preferZero) {
    if (lanes.length === 0) lanes.push({ sha: commit.sha, color });
    else lanes[0] = { sha: commit.sha, color };
    return { col: 0, color, matchSet };
  }
  return { col: allocLane(lanes, { sha: commit.sha, color }), color, matchSet };
}

function addPassSegments(
  lanes: (LaneSlot | null)[],
  col: number,
  matchSet: ReadonlySet<number>,
  segments: GraphSegment[],
) {
  for (let k = 0; k < lanes.length; k++) {
    if (k === col || matchSet.has(k) || !lanes[k]) continue;
    segments.push({ kind: "pass", fromCol: k, toCol: k, color: lanes[k]!.color });
  }
}

function routeParents(
  state: LayoutState,
  placed: { col: number; color: number },
  parents: readonly string[],
  segments: GraphSegment[],
) {
  const { lanes } = state;
  const { col, color } = placed;
  if (parents.length === 0) {
    lanes[col] = null;
    return;
  }
  const [firstParent, ...extraParents] = parents;
  const existingFirst = lanes.findIndex((slot, idx) => idx !== col && slot?.sha === firstParent);
  if (existingFirst >= 0) {
    // First parent is already flowing down another column: merge/fork curve into it and free col.
    segments.push({ kind: "out", fromCol: col, toCol: existingFirst, color });
    lanes[col] = null;
  } else {
    lanes[col] = { sha: firstParent, color };
    segments.push({ kind: "out", fromCol: col, toCol: col, color });
  }

  for (const parent of extraParents) {
    const existing = lanes.findIndex((slot) => slot?.sha === parent);
    if (existing >= 0) {
      segments.push({ kind: "out", fromCol: col, toCol: existing, color: lanes[existing]!.color });
    } else {
      const pColor = state.nextColor++ % LANE_COLORS;
      const pCol = allocLane(lanes, { sha: parent, color: pColor });
      segments.push({ kind: "out", fromCol: col, toCol: pCol, color: pColor });
    }
  }
}

function rowColSpan(col: number, segments: readonly GraphSegment[]): number {
  let rowCols = col + 1;
  for (const seg of segments) {
    if (seg.fromCol + 1 > rowCols) rowCols = seg.fromCol + 1;
    if (seg.toCol + 1 > rowCols) rowCols = seg.toCol + 1;
  }
  return rowCols;
}

export function layoutGraph(commits: readonly GraphCommit[]): GraphLayout {
  const state: LayoutState = { lanes: [], nextColor: 0 };
  const rows: RowLayout[] = [];
  let maxCols = 1;

  for (const commit of commits) {
    const segments: GraphSegment[] = [];
    const { col, color, matchSet } = placeCommit(state, commit, segments);
    addPassSegments(state.lanes, col, matchSet, segments);
    routeParents(state, { col, color }, commit.parents, segments);

    maxCols = Math.max(maxCols, rowColSpan(col, segments));
    // Trim trailing empty slots so lane array stays compact.
    while (state.lanes.length > 0 && state.lanes[state.lanes.length - 1] === null) state.lanes.pop();
    rows.push({ col, color, isMerge: commit.parents.length > 1, segments });
  }

  return { rows, maxCols };
}
