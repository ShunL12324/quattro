// A thread's own map in small: dots for the tasks, heads for the people who sit at one.
import type { ReactNode } from "react";

import type { MiniMap, MiniStop } from "./mini-map";

const CHECK = "m5 12.5 4.5 4.5L19 7.5";
const FLAG = "M6 21V4M6 5h11l-2.5 4L17 13H6";

function Mark({ d, x, y, size, className }: { d: string; x: number; y: number; size: number; className: string }) {
  return (
    <path className={className} transform={`translate(${x - size / 2} ${y - size / 2}) scale(${size / 24})`} d={d} />
  );
}

function Dot({ stop: { x, y, job, folded } }: { stop: MiniStop }) {
  if (folded)
    return (
      <>
        <circle className="is-done" cx={x} cy={y} r={5.5} />
        <Mark className="flat-ov-map-check" d={CHECK} x={x} y={y} size={8} />
      </>
    );
  if (!job) return <Mark className="flat-ov-map-flag" d={FLAG} x={x + 3.5} y={y - 1} size={12} />;
  if (job.state === "done") return <circle className="is-done" cx={x} cy={y} r={4} />;
  return <circle className={job.state ? `is-${job.state}` : undefined} cx={x} cy={y} r={3.6} />;
}

export function SmallMap({ map, head }: { map: MiniMap; head: (stop: MiniStop) => ReactNode }) {
  const seated = map.stops.filter((stop) => stop.seated);
  const fold = map.stops.find((stop) => stop.folded);
  return (
    <div className="flat-ov-map" style={{ width: map.width, height: map.height }}>
      <svg width={map.width} height={map.height} aria-hidden="true" data-layout-ignore="">
        {map.links.map((link) => (
          <path key={link.path} className={link.past ? "flat-ov-map-way is-past" : "flat-ov-map-way"} d={link.path} />
        ))}
        {map.stops.map(
          (stop) => !stop.seated && <Dot key={stop.job?.id ?? (stop.folded ? "fold" : "end")} stop={stop} />,
        )}
      </svg>
      {fold && (
        <span className="flat-ov-map-count" style={{ left: fold.x, top: fold.y }}>
          {fold.folded}
        </span>
      )}
      {seated.map((stop) => (
        <span key={stop.job!.id} className="flat-ov-map-seat" style={{ left: stop.x, top: stop.y }}>
          {head(stop)}
        </span>
      ))}
    </div>
  );
}
