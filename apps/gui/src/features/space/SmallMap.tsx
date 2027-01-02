// A thread's own tree in small: a block for each task, a head for whoever sits at one, and the goal with what is done.
import type { ReactNode } from "react";

import { jobKind, lineOrder } from "./flat-plan-helpers";
import type { Job, Zone } from "../work/model";
import type { SmallTree } from "./small-tree";
import type { TreeId } from "./task-graph";
import type { TreeMap } from "./tree-map";

const RADIUS = 14;

interface SmallMapProps {
  zone: Zone;
  map: TreeMap;
  small: SmallTree;
  head: (job: Job) => ReactNode;
}

export function SmallMap({ zone, map, small, head }: SmallMapProps) {
  const { view, cut, goal, seats, scale } = small;
  const byId = new Map(zone.steps.map((job) => [job.id, job]));
  const kindOf = (id: TreeId) => jobKind(byId.get(id as number)!, byId);
  const treeHeight = view.height * scale;
  const lines = map.lines.map((line) => ({ ...line, kind: kindOf(line.from) })).sort(lineOrder);
  return (
    <div
      className="flat-ov-map"
      style={{ width: small.width, height: small.height, "--head": `${small.head}px` } as React.CSSProperties}
    >
      <svg
        className={["flat-ov-map-tree", cut.above && "is-cut-above", cut.below && "is-cut-below"]
          .filter(Boolean)
          .join(" ")}
        width={small.width}
        height={treeHeight}
        viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
        aria-hidden="true"
        data-layout-ignore=""
      >
        {lines.map(({ from, path, kind }) => (
          <path key={from} className={`flat-ov-map-line is-${kind}`} d={path} />
        ))}
        {map.nodes.map(({ id, x, y, width, height }) => (
          <rect key={id} className={`is-${kindOf(id)}`} {...{ x, y, width, height }} rx={RADIUS} />
        ))}
      </svg>
      <SmallGoal zone={zone} goal={goal} scale={scale} />
      {seats.map(({ node, x, y }) => (
        <span key={node.id} className="flat-ov-map-seat" style={{ left: x, top: y }}>
          {head(byId.get(node.id as number)!)}
        </span>
      ))}
    </div>
  );
}

function SmallGoal({ zone, goal, scale }: { zone: Zone; goal: SmallTree["goal"]; scale: number }) {
  const { x, y, width, height } = goal;
  const bar = { x: 5, y: height / 2 - 1.25, height: 2.5, rx: 1.25 };
  const long = width - 10;
  return (
    <svg
      className="flat-ov-map-goal"
      style={{ left: x, top: y }}
      {...{ width, height }}
      aria-hidden="true"
      data-layout-ignore=""
    >
      <rect className="is-goal" {...{ width, height }} rx={RADIUS * scale} />
      {zone.total > 0 && (
        <>
          <rect className="is-rest" {...bar} width={long} />
          <rect className="is-past" {...bar} width={(long * zone.done) / zone.total} />
        </>
      )}
    </svg>
  );
}
