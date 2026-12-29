import type { PointerEvent } from "react";

import type { canvasLayout } from "./canvas-layout";
import type { FlatRow } from "./flat-route";

type CanvasEdge = ReturnType<typeof canvasLayout>["edges"][number];
type CanvasNode = ReturnType<typeof canvasLayout>["nodes"][number];
type EdgeTone = "default" | "done" | "ask" | "bad" | "run";

export interface HoveredEdge {
  from: number;
  to: number;
}

interface FlatPlanEdgesProps {
  width: number;
  height: number;
  rows: readonly FlatRow[];
  nodes: readonly CanvasNode[];
  edges: readonly CanvasEdge[];
  litEdges: ReadonlySet<string>;
  onHoverEdge?: (edge: HoveredEdge | null) => void;
}

const STUB_HEIGHT = 8;

function edgeTone(edge: CanvasEdge, rows: readonly FlatRow[]): EdgeTone {
  const fromRow = rows[edge.from];
  const toRow = rows[edge.to];
  const fromState = fromRow?.kind === "task" ? fromRow.job.state : "";
  const toState = toRow?.kind === "task" ? toRow.job.state : "";
  if (fromState === "bad") return "bad";
  if (fromState === "ask") return "ask";
  if (toState === "run") return "run";
  if (edge.done && toState === "done") return "done";
  return "default";
}

function edgeFromEvent(target: EventTarget | null): HoveredEdge | null {
  if (!(target instanceof Element)) return null;
  const group = target.closest<SVGGElement>("g[data-edge-from][data-edge-to]");
  if (!group) return null;
  const from = Number(group.dataset.edgeFrom);
  const to = Number(group.dataset.edgeTo);
  return Number.isFinite(from) && Number.isFinite(to) ? { from, to } : null;
}

export function FlatPlanEdges({ width, height, rows, nodes, edges, litEdges, onHoverEdge }: FlatPlanEdgesProps) {
  const stubs = nodes.filter(
    (node): node is CanvasNode & { row: Extract<FlatRow, { kind: "task" }> } =>
      node.row.kind === "task" && Boolean(node.row.earlierIds?.length),
  );
  if (!width || !height || (edges.length === 0 && stubs.length === 0)) return null;

  const ordered = edges
    .map((edge) => ({ edge, tone: edgeTone(edge, rows), lit: litEdges.has(`${edge.from}:${edge.to}`) }))
    .sort((a, b) => Number(a.tone === "run") - Number(b.tone === "run"));
  const topEdges = ordered.filter((entry) => entry.lit);

  const handlePointerOver = (e: PointerEvent<SVGSVGElement>) => {
    onHoverEdge?.(edgeFromEvent(e.target));
  };
  const handlePointerOut = (e: PointerEvent<SVGSVGElement>) => {
    if (!edgeFromEvent(e.relatedTarget)) onHoverEdge?.(null);
  };
  const handlePointerLeave = () => {
    onHoverEdge?.(null);
  };

  const renderEdge = ({ edge, tone, lit }: { edge: CanvasEdge; tone: EdgeTone; lit: boolean }) => {
    const key = `${edge.from}:${edge.to}`;
    const target = nodes[edge.to];
    const ex = target ? target.x + target.width / 2 : null;
    const ey = target ? target.y : null;
    return (
      <g
        key={key}
        className={`fp-edge-group is-${tone}${lit ? " is-lit" : ""}`}
        data-flat-edge={key}
        data-edge-from={edge.from}
        data-edge-to={edge.to}
        data-edge-tone={tone}
        data-edge-lit={lit ? "1" : undefined}
      >
        <path className="fp-edge-halo" pathLength={100} d={edge.path} />
        <path
          className={`fp-edge is-${tone}${lit ? " is-lit" : ""}`}
          data-edge-lit={lit ? "1" : undefined}
          d={edge.path}
        />
        {ex !== null && ey !== null && (
          <path className="fp-edge-tip" d={`M${ex - 3.5} ${ey - 6}L${ex} ${ey - 1}L${ex + 3.5} ${ey - 6}`} />
        )}
        <path className="fp-edge-hit" d={edge.path} />
      </g>
    );
  };

  const renderTopEdge = ({ edge, tone }: { edge: CanvasEdge; tone: EdgeTone }) => {
    const key = `top:${edge.from}:${edge.to}`;
    const target = nodes[edge.to];
    const ex = target ? target.x + target.width / 2 : null;
    const ey = target ? target.y : null;
    return (
      <g key={key} className={`fp-edge-group is-${tone} is-lit`}>
        <path className="fp-edge-halo" pathLength={100} d={edge.path} />
        <path className={`fp-edge-top is-${tone} is-lit`} d={edge.path} />
        {ex !== null && ey !== null && (
          <path className="fp-edge-tip" d={`M${ex - 3.5} ${ey - 6}L${ex} ${ey - 1}L${ex + 3.5} ${ey - 6}`} />
        )}
      </g>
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
      onPointerOver={onHoverEdge ? handlePointerOver : undefined}
      onPointerOut={onHoverEdge ? handlePointerOut : undefined}
      onPointerLeave={onHoverEdge ? handlePointerLeave : undefined}
    >
      <g className="fp-edges">{ordered.map(renderEdge)}</g>
      {topEdges.length > 0 && (
        <g className="fp-edges-top" pointerEvents="none" aria-hidden="true">
          {topEdges.map(renderTopEdge)}
        </g>
      )}
      {stubs.length > 0 && (
        <g className="fp-stubs">
          {stubs.map((node) => {
            const cx = node.x + node.width / 2;
            return (
              <path
                key={`stub:${node.row.key}`}
                className="fp-edge-stub"
                data-flat-stub={node.row.job.id}
                d={`M${cx} ${node.y}V${node.y - STUB_HEIGHT}`}
              />
            );
          })}
        </g>
      )}
    </svg>
  );
}
