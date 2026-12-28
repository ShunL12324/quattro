import { useId } from "react";

import type { canvasLayout } from "./canvas-layout";
import type { FlatRow } from "./flat-route";

type CanvasEdge = ReturnType<typeof canvasLayout>["edges"][number];
type EdgeTone = "default" | "done" | "ask" | "bad" | "run";

interface FlatPlanEdgesProps {
  width: number;
  height: number;
  rows: readonly FlatRow[];
  edges: readonly CanvasEdge[];
  litEdges: ReadonlySet<string>;
}

const TONES: readonly EdgeTone[] = ["default", "done", "ask", "bad", "run"];

function edgeTone(edge: CanvasEdge, rows: readonly FlatRow[]): EdgeTone {
  const toRow = rows[edge.to];
  if (toRow?.kind === "task") {
    if (toRow.job.state === "ask") return "ask";
    if (toRow.job.state === "bad") return "bad";
    if (toRow.job.state === "run") return "run";
  }
  return edge.done ? "done" : "default";
}

export function FlatPlanEdges({ width, height, rows, edges, litEdges }: FlatPlanEdgesProps) {
  const prefix = useId().replace(/:/g, "");
  if (!width || !height || edges.length === 0) return null;

  const baseEdges: CanvasEdge[] = [];
  const topEdges: CanvasEdge[] = [];
  for (const edge of edges) {
    if (litEdges.has(`${edge.from}:${edge.to}`)) topEdges.push(edge);
    else baseEdges.push(edge);
  }

  const renderEdge = (edge: CanvasEdge, lit: boolean) => {
    const tone = edgeTone(edge, rows);
    const markerId = `${prefix}-${lit ? `lit-${tone}` : tone}`;
    const cls = `fp-edge is-${tone}${lit ? " is-lit" : ""}`;
    return (
      <path
        key={`${edge.from}:${edge.to}`}
        d={edge.path}
        className={cls}
        data-edge-lit={lit ? "1" : undefined}
        markerEnd={`url(#${markerId})`}
      />
    );
  };

  return (
    <svg
      className="fp-svg"
      data-layout-ignore=""
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
    >
      <defs>
        {TONES.map((tone) => (
          <marker
            key={tone}
            id={`${prefix}-${tone}`}
            viewBox="0 0 7 6"
            refX="6"
            refY="3"
            markerWidth="6"
            markerHeight="6"
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <path d="M0 0.5 L6.5 3 L0 5.5 Z" className={`fp-arrow is-${tone}`} />
          </marker>
        ))}
        {TONES.map((tone) => (
          <marker
            key={`lit-${tone}`}
            id={`${prefix}-lit-${tone}`}
            viewBox="0 0 7 6"
            refX="6"
            refY="3"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <path d="M0 0.5 L6.5 3 L0 5.5 Z" className={`fp-arrow is-${tone} is-lit`} />
          </marker>
        ))}
      </defs>
      <g className="fp-edges">
        {baseEdges.map((edge) => renderEdge(edge, false))}
        {topEdges.map((edge) => renderEdge(edge, true))}
      </g>
    </svg>
  );
}
