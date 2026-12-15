// Pure topological lane layout for the git commit graph (apps/gui/src/features/graph).
// Assigns each commit a column + color index and produces row-local vertical/bezier segments that
// connect seamlessly from row i bottom (y = H) to row i+1 top (y = 0).
import type { GraphCommit } from "../../lib/api";

export const LANE_COLORS = 6;

export interface GraphSegment {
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

function allocLane(lanes: (LaneSlot | null)[], slot: LaneSlot): number {
  const free = lanes.indexOf(null);
  if (free >= 0) {
    lanes[free] = slot;
    return free;
  }
  lanes.push(slot);
  return lanes.length - 1;
}

export function layoutGraph(commits: readonly GraphCommit[]): GraphLayout {
  const lanes: (LaneSlot | null)[] = [];
  const rows: RowLayout[] = [];
  let nextColor = 0;
  let maxCols = 1;

  for (const commit of commits) {
    const segments: GraphSegment[] = [];

    // 1. Find every active lane currently pointing to this commit.
    const matches: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i]?.sha === commit.sha) matches.push(i);
    }

    let col: number;
    let color: number;
    const matchSet = new Set(matches);

    if (matches.length > 0) {
      col = matches[0];
      color = lanes[col]!.color;
      segments.push({ kind: "in", fromCol: col, toCol: col, color });
      // Secondary matching lanes converge into this commit and are freed.
      for (let m = 1; m < matches.length; m++) {
        const from = matches[m];
        segments.push({ kind: "in", fromCol: from, toCol: col, color: lanes[from]!.color });
        lanes[from] = null;
      }
    } else {
      // New branch tip (not yet referenced by any child above).
      const preferZero = !!commit.is_head && (lanes.length === 0 || lanes[0] === null);
      color = preferZero ? 0 : nextColor++ % LANE_COLORS;
      if (preferZero && nextColor === 0) nextColor = 1;
      if (preferZero) {
        if (lanes.length === 0) lanes.push({ sha: commit.sha, color });
        else lanes[0] = { sha: commit.sha, color };
        col = 0;
      } else {
        col = allocLane(lanes, { sha: commit.sha, color });
      }
    }

    // 2. Active unrelated lanes pass straight through top → bottom.
    for (let k = 0; k < lanes.length; k++) {
      if (k === col || matchSet.has(k) || !lanes[k]) continue;
      segments.push({ kind: "pass", fromCol: k, toCol: k, color: lanes[k]!.color });
    }

    // 3. Route outgoing parent rails from (col, mid) → bottom.
    if (commit.parents.length === 0) {
      lanes[col] = null;
    } else {
      const [firstParent, ...extraParents] = commit.parents;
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
          const pColor = nextColor++ % LANE_COLORS;
          const pCol = allocLane(lanes, { sha: parent, color: pColor });
          segments.push({ kind: "out", fromCol: col, toCol: pCol, color: pColor });
        }
      }
    }

    // Track maximum column width touched on this row before trimming.
    let rowCols = col + 1;
    for (const seg of segments) {
      if (seg.fromCol + 1 > rowCols) rowCols = seg.fromCol + 1;
      if (seg.toCol + 1 > rowCols) rowCols = seg.toCol + 1;
    }
    if (rowCols > maxCols) maxCols = rowCols;

    // Trim trailing empty slots so lane array stays compact.
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();

    rows.push({ col, color, isMerge: commit.parents.length > 1, segments });
  }

  return { rows, maxCols };
}
