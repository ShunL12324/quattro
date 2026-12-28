import { type JobKind, jobKind } from "./flat-plan-helpers";
import { type FlatEdge, flatPath, type FlatRow } from "./flat-route";
import type { Job } from "./model";

interface FlatPlanSvgProps {
  rows: readonly FlatRow[];
  edges: readonly FlatEdge[];
  byId: ReadonlyMap<number, Job>;
  centers: readonly number[];
  height: number;
  nodeX: number;
  laneGap: number;
  railWidth: number;
  selectedIndex: number;
}

function nodeTone(row: FlatRow, byId: ReadonlyMap<number, Job>): JobKind | "branch-open" | "branch-folded" {
  if (row.kind === "branch") return row.folded ? "branch-folded" : "branch-open";
  return jobKind(row.job, byId);
}

function NodeMark({
  cx,
  cy,
  tone,
  selected,
}: {
  cx: number;
  cy: number;
  tone: ReturnType<typeof nodeTone>;
  selected: boolean;
}) {
  if (tone === "branch-open") {
    return <circle cx={cx} cy={cy} r={2.5} className="fp-node-dot is-branch-open" />;
  }
  if (tone === "done" || tone === "branch-folded") {
    const r = tone === "branch-folded" ? 6 : 5.5;
    return (
      <g className={`fp-node is-done${selected ? " is-selected" : ""}`}>
        <circle cx={cx} cy={cy} r={r} className="fp-node-fill" />
        <path
          d={`M${cx - 2.6} ${cy + 0.1} L${cx - 0.7} ${cy + 2} L${cx + 2.8} ${cy - 1.9}`}
          className="fp-node-check"
        />
      </g>
    );
  }
  if (tone === "ask" || tone === "bad" || tone === "run") {
    return (
      <g className={`fp-node is-${tone}${selected ? " is-selected" : ""}`}>
        <circle cx={cx} cy={cy} r={5.2} className="fp-node-fill" />
      </g>
    );
  }
  const r = tone === "handed" ? 4.8 : tone === "ready" ? 4.5 : 4;
  return (
    <g className={`fp-node is-${tone}${selected ? " is-selected" : ""}`}>
      <circle cx={cx} cy={cy} r={r} className="fp-node-ring" />
    </g>
  );
}

export function FlatPlanSvg({
  rows,
  edges,
  byId,
  centers,
  height,
  nodeX,
  laneGap,
  railWidth,
  selectedIndex,
}: FlatPlanSvgProps) {
  if (!height || centers.length !== rows.length) return null;
  return (
    <svg
      className="fp-svg"
      data-layout-ignore=""
      aria-hidden="true"
      width={railWidth + 4}
      height={height}
      viewBox={`0 0 ${railWidth + 4} ${height}`}
    >
      <g className="fp-edges">
        {edges.map((edge) => {
          const fromY = centers[edge.from];
          const toY = centers[edge.to];
          if (fromY === undefined || toY === undefined) return null;
          const lit = selectedIndex >= 0 && (edge.from === selectedIndex || edge.to === selectedIndex);
          const toRow = rows[edge.to];
          const urgent =
            toRow?.kind === "task" && (toRow.job.state === "ask" || toRow.job.state === "bad")
              ? ` is-${toRow.job.state}`
              : "";
          const cls = `fp-edge${edge.done ? " is-done" : ""}${urgent}${lit ? " is-lit" : ""}`;
          return <path key={`${edge.from}:${edge.to}`} d={flatPath(edge, centers, nodeX, laneGap)} className={cls} />;
        })}
      </g>
      <g className="fp-nodes">
        {rows.map((row, index) => {
          const cy = centers[index];
          if (cy === undefined) return null;
          return (
            <NodeMark key={row.key} cx={nodeX} cy={cy} tone={nodeTone(row, byId)} selected={index === selectedIndex} />
          );
        })}
      </g>
    </svg>
  );
}
