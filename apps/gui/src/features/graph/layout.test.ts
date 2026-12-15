import { describe, expect, it } from "vitest";

import type { GraphCommit } from "../../lib/api";
import { layoutGraph } from "./layout";

function mk(sha: string, parents: string[], extra: Partial<GraphCommit> = {}): GraphCommit {
  return {
    sha,
    short: sha.slice(0, 7),
    parents,
    subject: sha,
    author: "dev",
    committed_at: "2026-12-16T02:00:00Z",
    refs: [],
    ...extra,
  };
}

describe("layoutGraph", () => {
  it("lays out linear history in a single lane", () => {
    const commits = [mk("c3", ["c2"], { is_head: true }), mk("c2", ["c1"]), mk("c1", [])];
    const { rows, maxCols } = layoutGraph(commits);
    expect(maxCols).toBe(1);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0]);
    // Tip has only outgoing rail; middle has in + out; root has only incoming rail.
    expect(rows[0].segments.map((s) => s.kind)).toEqual(["out"]);
    expect(rows[1].segments.map((s) => s.kind)).toEqual(["in", "out"]);
    expect(rows[2].segments.map((s) => s.kind)).toEqual(["in"]);
  });

  it("opens a second lane for merges and converges back on the fork point", () => {
    // m merges main1 (first parent) and feat (second parent), both based on base.
    const commits = [
      mk("m", ["main1", "feat"], { is_head: true }),
      mk("feat", ["base"]),
      mk("main1", ["base"]),
      mk("base", []),
    ];
    const { rows, maxCols } = layoutGraph(commits);
    expect(maxCols).toBe(2);
    expect(rows[0].isMerge).toBe(true);
    expect(rows[0].col).toBe(0);
    // Merge emits straight rail for main1 (0->0) and curved rail for feat (0->1).
    expect(rows[0].segments).toContainEqual(expect.objectContaining({ kind: "out", fromCol: 0, toCol: 1 }));
    // feat sits on lane 1 while main1 passes through on lane 0.
    expect(rows[1].col).toBe(1);
    expect(rows[1].segments).toContainEqual(expect.objectContaining({ kind: "pass", fromCol: 0, toCol: 0 }));
    // main1 sits on lane 0 and curves into base on lane 1 (or base converges).
    expect(rows[2].col).toBe(0);
    expect(rows[3].col).toBe(1);
  });

  it("handles two independent branch tips converging on a common base", () => {
    const commits = [mk("head", ["base"], { is_head: true }), mk("wt", ["base"]), mk("base", [])];
    const { rows, maxCols } = layoutGraph(commits);
    expect(maxCols).toBe(2);
    expect(rows[0].col).toBe(0);
    expect(rows[1].col).toBe(1);
    // wt curves into base's already-allocated lane 0.
    expect(rows[1].segments).toContainEqual(expect.objectContaining({ kind: "out", fromCol: 1, toCol: 0 }));
    expect(rows[2].col).toBe(0);
  });
});
