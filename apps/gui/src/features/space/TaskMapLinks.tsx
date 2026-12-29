import type { TaskMap } from "./task-map";

/** The curves from the end of a task to the start of the next. */
export function TaskMapLinks({ map, lit }: { map: TaskMap; lit: ReadonlySet<string> }) {
  return (
    <svg className="fp-links" width={map.width} height={map.height} aria-hidden="true" data-layout-ignore="">
      {map.links.map(({ from, to, past, path }) => {
        const key = `${from}:${to}`;
        const on = lit.has(key);
        return (
          // A curve that changed its way is a new one: it fades in when the tasks have moved.
          <path
            key={`${key} ${path}`}
            className={`fp-link${past ? " is-past" : ""}${on ? " is-traced" : ""}`}
            d={path}
            data-flat-edge=""
            data-edge-from={from}
            data-edge-to={to}
            data-edge-lit={on ? "1" : undefined}
          />
        );
      })}
    </svg>
  );
}
