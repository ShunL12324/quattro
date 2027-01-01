export type RingTone = "accent" | "good" | "muted" | "warn" | "bad";

/** A stationary silhouette for each task state. Only real subtask counts
 * draw a proportional sector. A working owner can change the colour, never the shape. */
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
  const part = Math.max(0, Math.min(100, percent));
  const angle = (2 * Math.PI * part) / 100;
  const sector =
    part === 100 ? (
      <circle cx="12" cy="12" r="6" />
    ) : part > 0 ? (
      <path d={`M12 12V6A6 6 0 ${part > 50 ? 1 : 0} 1 ${12 + 6 * Math.sin(angle)} ${12 - 6 * Math.cos(angle)}Z`} />
    ) : null;
  return (
    <svg
      className={`task-ring ${tone} ${running ? "is-running" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      strokeWidth={size <= 14 ? 2 : 1.8}
      aria-hidden="true"
    >
      {tone === "bad" ? (
        <path strokeLinejoin="round" d="M8 3h8l5 5v8l-5 5H8l-5-5V8ZM8 12h8" />
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          {waiting ? (
            <path d="M9.5 9.7a2.6 2.6 0 1 1 3.9 2.2q-1.4.8-1.4 2.1M12 17v.1" />
          ) : (
            <g fill="currentColor" stroke="none">
              {sector}
            </g>
          )}
        </>
      )}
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
