import { type JobKind, jobKind } from "./flat-plan-helpers";
import type { Job } from "./model";
import type { TreeId } from "./task-graph";
import type { TreeMap, TreeTrace } from "./tree-map";

/** From below to above: where lines meet, the one that matters most is seen. */
const ORDER: Record<JobKind, number> = { wait: 0, ready: 0, done: 1, run: 2, handed: 2, bad: 3, question: 4, ask: 5 };

interface TreeLinesProps {
  map: TreeMap;
  byId: ReadonlyMap<number, Job>;
  trace: TreeTrace | null;
}

/** The lines of the tree, each in the colour of the task it leaves. Light runs along those on which somebody works. */
export function TreeLines({ map, byId, trace }: TreeLinesProps) {
  const kindOf = (id: TreeId): JobKind => {
    const job = typeof id === "number" ? byId.get(id) : undefined;
    return job ? jobKind(job, byId) : "wait";
  };
  const lines = map.lines
    .map((line) => ({
      ...line,
      kind: kindOf(line.from),
      lit: Boolean(trace?.on.has(line.from) && trace.on.has(line.to)),
    }))
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  return (
    <svg className="fp-links" width={map.width} height={map.height} aria-hidden="true" data-layout-ignore="">
      {lines.map(({ from, to, path, kind, lit }) => (
        <g key={`${from}:${to} ${path}`} className={`fp-line is-${kind}${lit ? " is-traced" : ""}`}>
          <path className="fp-link" d={path} data-flat-edge="" data-edge-from={from} data-edge-to={to} />
          {kind === "run" && <path className="fp-flow" d={path} />}
        </g>
      ))}
      {trace?.also.map(({ from, to, path }) => (
        <path
          key={`also ${from}:${to}`}
          className={`fp-line fp-also is-${kindOf(from)} is-traced`}
          d={path}
          data-flat-wait=""
          data-edge-from={from}
          data-edge-to={to}
        />
      ))}
    </svg>
  );
}
