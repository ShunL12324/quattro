import type { TaskMap } from "./task-map";

/** The road between the tasks, and on it how much of each task at work is done. */
export function TaskMapLinks({ map, lit }: { map: TaskMap; lit: ReadonlySet<number> }) {
  // (to the end and from the finished work, a line belongs to the task it joins)
  const isLit = (stop: TaskMap["links"][number]["from"]) => typeof stop !== "number" || lit.has(stop);
  return (
    <svg className="fp-links" width={map.width} height={map.height} aria-hidden="true" data-layout-ignore="">
      {map.links.map(({ from, to, past, path }) => {
        const on = lit.size > 0 && isLit(from) && isLit(to);
        return (
          // A line that changed its way is a new one: it fades in when the tasks have moved.
          <path
            key={`${from}:${to} ${path}`}
            className={`fp-link${past ? " is-past" : ""}${on ? " is-traced" : ""}`}
            d={path}
            data-flat-edge=""
            data-edge-from={from}
            data-edge-to={to}
            data-edge-lit={on ? "1" : undefined}
          />
        );
      })}
      {map.parts.map(({ job, path }) => (
        <path
          key={`${job.id} ${path}`}
          className={`fp-link is-part is-${job.state}${lit.has(job.id) ? " is-traced" : ""}`}
          d={path}
        />
      ))}
    </svg>
  );
}
