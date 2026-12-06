import { useId } from "react";

// A card's stage, drawn by hand: a small mark (待开始 an open ring, 进行中 a pen going round,
// 已完成 a tick) and a track of the three stages, inked up to where the card is. Strokes draw in
// when they appear; 进行中 keeps moving. The end frames are the plain drawing (reduced motion: no motion).

const TAU = Math.PI * 2;

/** A ring as a hand draws it: the radius wavers and the ends overlap (or leave a gap). */
function ring(r: number, wobble: number[], start = -1.95, sweep = TAU + 0.42) {
  const pts = wobble.map((w, i) => {
    const a = start + (sweep * i) / (wobble.length - 1);
    return [Math.cos(a) * r * (1 + w), Math.sin(a) * r * (1 + w)] as const;
  });
  const f = (n: number) => n.toFixed(2);
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    d += `Q${f(x)} ${f(y)} ${f((x + nx) / 2)} ${f((y + ny) / 2)}`;
  }
  const [lx, ly] = pts[pts.length - 1];
  return `${d}L${f(lx)} ${f(ly)}`;
}

// fixed wobbles: the same drawing every time
const W = [
  [0.02, -0.04, 0.05, 0.01, -0.03, 0.04, -0.02, 0.03, -0.05, 0.02, 0.06],
  [-0.03, 0.04, -0.01, 0.05, 0.02, -0.04, 0.03, -0.02, 0.04, -0.03, 0.05],
  [0.04, -0.02, 0.03, -0.05, 0.02, 0.05, -0.03, 0.01, 0.04, -0.04, 0.03],
];

const MARK_RING = ring(5.6, W[0]);
const MARK_OPEN = ring(5.6, W[1], -1.2, TAU - 0.75);
const MARK_TICK = "M4.9 8.5q1.2.8 2.2 2q1.5-2.7 4.1-4.8";

/** The stage as a 16px drawing (section heads, the compact rows of finished cards). */
export function StageMark({ stage, size = 16 }: { stage: number; size?: number }) {
  return (
    <svg className={`stage-mark stage-mark--${stage}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <g transform="translate(8 8)">
        {stage === 0 && <path className="sa-pencil sa-draw" d={MARK_OPEN} pathLength={1} />}
        {stage === 1 && (
          <>
            <path className="sa-pencil" d={MARK_RING} />
            <g className="sa-orbit">
              <path className="sa-pen" d={MARK_RING} pathLength={1} />
            </g>
            <circle className="sa-dot sa-beat" r="1.5" />
          </>
        )}
        {stage === 2 && <path className="sa-ink sa-draw" d={MARK_RING} pathLength={1} />}
      </g>
      {stage === 2 && <path className="sa-tick sa-draw sa-late" d={MARK_TICK} pathLength={1} />}
    </svg>
  );
}

// the track: three stations joined by a wavering line
type Geo = { w: number; h: number; xs: [number, number, number]; y: number; r: number; k: number };
const FULL: Geo = { w: 300, h: 26, xs: [11, 150, 289], y: 13, r: 7, k: 1.6 };
const MINI: Geo = { w: 58, h: 14, xs: [6, 29, 52], y: 7, r: 4, k: 0.6 };

const seg = (g: Geo, a: number, b: number, flip: number) =>
  `M${a + g.r + 1} ${g.y}C${a + (b - a) * 0.32} ${g.y - g.k * flip} ${a + (b - a) * 0.68} ${g.y + g.k * flip} ${b - g.r - 1} ${g.y}`;

const RINGS = { full: W.map((w) => ring(FULL.r, w)), mini: W.map((w) => ring(MINI.r, w)) };

/**
 * The three stages as a drawn track. `mini` is the small one in a folded card (no labels).
 * Past stations are inked and filled, the current one is drawn (进行中: a pen goes round it and ink
 * runs on towards 已完成), later ones are pencil.
 */
export function StageTrack({ stage, mini = false, labels }: { stage: number; mini?: boolean; labels?: string[] }) {
  const g = mini ? MINI : FULL;
  const flowId = `sa-flow-${useId().replace(/:/g, "")}`;
  const rings = mini ? RINGS.mini : RINGS.full;
  const done = stage >= 2;
  const tick = mini ? "M-1.9 0.2q.8.6 1.4 1.3q1-1.8 2.7-3.1" : "M-3.4.3q1.5 1 2.6 2.4q1.9-3.4 4.9-5.8";
  const track = (
    <svg
      className={`stage-track ${mini ? "stage-track--mini" : ""} is-${["todo", "doing", "done"][stage]}`}
      viewBox={`0 0 ${g.w} ${g.h}`}
      width={mini ? g.w : undefined}
      height={mini ? g.h : undefined}
      aria-hidden
    >
      {stage === 1 && (
        <defs>
          {/* the stream gathers strength towards 已完成 */}
          <linearGradient id={flowId} gradientUnits="userSpaceOnUse" x1={g.xs[1]} x2={g.xs[2]} y1="0" y2="0">
            <stop offset="0" style={{ stopColor: "var(--signal)", stopOpacity: 0.3 }} />
            <stop offset="1" style={{ stopColor: "var(--signal)", stopOpacity: 1 }} />
          </linearGradient>
        </defs>
      )}
      {[0, 1].map((i) => (
        <g key={i}>
          {!(i === 1 && stage === 1) && (
            <path className="sa-pencil sa-dashed" d={seg(g, g.xs[i], g.xs[i + 1], i ? -1 : 1)} />
          )}
          {i < stage && (
            <path
              className="sa-ink sa-draw"
              style={{ animationDelay: `${i * 260}ms` }}
              d={seg(g, g.xs[i], g.xs[i + 1], i ? -1 : 1)}
              pathLength={1}
            />
          )}
          {i === 1 && stage === 1 && (
            <>
              {/* 进行中: work streams on towards 已完成, a brighter pulse riding it */}
              <path className="sa-march" stroke={`url(#${flowId})`} d={seg(g, g.xs[1], g.xs[2], -1)} />
              <path className="sa-comet" d={seg(g, g.xs[1], g.xs[2], -1)} pathLength={1} />
            </>
          )}
        </g>
      ))}
      {g.xs.map((x, i) => {
        const past = i < stage || done;
        const now = i === stage && !done;
        return (
          <g key={i} transform={`translate(${x} ${g.y})`}>
            {past || now ? (
              <path
                className={`${now && stage === 1 ? "sa-pencil" : "sa-ink"} sa-draw`}
                style={{ animationDelay: `${i * 260}ms` }}
                d={rings[i]}
                pathLength={1}
              />
            ) : (
              <path className="sa-pencil" d={rings[i]} />
            )}
            {now && stage === 1 && (
              <g className="sa-orbit">
                <path className="sa-pen" d={rings[i]} pathLength={1} />
              </g>
            )}
            {past && !(done && i === 2) && <circle className="sa-dot" r={g.r * 0.36} />}
            {now && <circle className="sa-dot sa-beat" r={g.r * 0.3} />}
            {done && i === 2 && (
              <path className="sa-tick sa-draw sa-late" d={tick} pathLength={1} style={{ animationDelay: "640ms" }} />
            )}
          </g>
        );
      })}
    </svg>
  );
  if (mini || !labels) return track;
  return (
    <div className="stage-track-wrap">
      {track}
      <div className="stage-track-labels">
        {labels.map((l, i) => (
          <span key={l} className={i < stage || done ? "past" : i === stage ? "now" : ""}>
            {l}
          </span>
        ))}
      </div>
    </div>
  );
}
