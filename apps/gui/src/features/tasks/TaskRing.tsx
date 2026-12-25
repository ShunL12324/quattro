// Silver task primitives: circular progress ring (24x24 viewBox, r=9 so its optical left margin
// matches --inset-round and Icon name="done") and SVG tree-line joint (trunk + smooth curved elbow).

import { restAway } from "../../lib/away";

export type RingTone = "accent" | "good" | "muted" | "warn" | "bad";

const R = 9;
const CIRC = 2 * Math.PI * R;

/** Circular progress ring for task rows, subtasks, and section headers.
 *  Static by default; only animates when `running` is true (lib:frontend-pitfalls). */
export function TaskRing({
  percent = 0,
  size = 16,
  tone = "muted",
  waiting = false,
  running = false,
}: {
  percent?: number;
  size?: number;
  tone?: RingTone;
  waiting?: boolean;
  running?: boolean;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const arc = running && clamped === 0 ? CIRC * 0.28 : (clamped / 100) * CIRC;
  const stroke = size <= 14 ? 2.2 : size >= 36 ? 1.8 : 2;
  return (
    <svg
      ref={running ? restAway : undefined}
      className={`task-ring ${tone} ${running ? "is-running" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle
        className="ring-track"
        cx="12"
        cy="12"
        r={R}
        strokeWidth={stroke}
        strokeDasharray={clamped === 0 && !running && !waiting ? "2.6 3.3" : undefined}
      />
      {(arc > 0 || running) && (
        <circle
          className="ring-arc"
          cx="12"
          cy="12"
          r={R}
          strokeWidth={stroke + 0.3}
          strokeDasharray={`${arc.toFixed(2)} ${CIRC.toFixed(2)}`}
        />
      )}
      {waiting && <path d="M12 7.5V12l3 2" strokeWidth={stroke} />}
    </svg>
  );
}

/** SVG vertical trunk + smooth curved elbow connecting a subtask row to its parent. */
export function TreeJoint({ span = 13 }: { span?: number }) {
  return (
    <span className="tree-joint" aria-hidden="true">
      <svg className="trunk">
        <line x1=".5" x2=".5" y2="100%" />
      </svg>
      <svg className="elbow" width={span} height="8">
        <path d={`M.5 0 Q.5 6.5 7 6.5 H${span}`} />
      </svg>
    </span>
  );
}
