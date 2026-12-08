import { Fragment } from "react";

// A card's stage. The mark fills as the work goes: 待开始 an empty ring, 进行中 a ring half full,
// 已完成 a soft green disc with a tick. The track lines the three stages up and inks them up to
// where the card is. Both move only while someone is actually working (`live`); otherwise they
// are still drawings. Each plays a short motion of its own parts on hover; the end frame is the
// resting drawing.

/** The stage as a 16px mark (section heads, the one-line rows of finished cards). */
export function StageMark({ stage, size = 16, live = false }: { stage: number; size?: number; live?: boolean }) {
  return (
    <svg
      className={`stage-mark stage-mark--${stage} ${live && stage === 1 ? "is-live" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      {stage === 0 && <circle className="sm-ring" cx="8" cy="8" r="6" pathLength={1} />}
      {stage === 1 && (
        <>
          <circle className="sm-ring" cx="8" cy="8" r="6" />
          <g className="sm-fill">
            <path d="M8 4.25a3.75 3.75 0 0 1 0 7.5z" />
          </g>
        </>
      )}
      {stage === 2 && (
        <>
          <circle className="sm-disc" cx="8" cy="8" r="6.75" />
          <path className="sm-check" d="M5.25 8.25l1.9 1.9 3.6-3.9" pathLength={1} />
        </>
      )}
    </svg>
  );
}

const CHECK = <path d="M3.2 6.2l1.8 1.8 3.8-4" pathLength={1} />;

/**
 * The three stages as a track of stations joined by lines (plain CSS boxes, so it stays crisp at
 * any zoom). `mini` is the small one in a folded card. Past stations are filled, the current one
 * is a ring with a dot; 已完成 ends in the green tick. `live` (its owner is running): the line on
 * from 进行中 carries a moving pulse.
 */
export function StageTrack({
  stage,
  mini = false,
  labels,
  live = false,
}: {
  stage: number;
  mini?: boolean;
  labels?: string[];
  live?: boolean;
}) {
  const done = stage >= 2;
  const node = (i: number) => (done && i === 2 ? "end" : i < stage ? "past" : i === stage ? "now" : "");
  const track = (
    <span
      className={`strack ${mini ? "strack--mini" : ""} is-${["todo", "doing", "done"][stage]} ${live && stage === 1 ? "is-live" : ""}`}
      aria-hidden
    >
      {[0, 1, 2].map((i) => (
        <Fragment key={i}>
          {i > 0 && <i className={`st-link ${i <= stage ? "past" : ""} ${i === stage + 1 ? "next" : ""}`} />}
          <i className={`st-node ${node(i)}`}>
            {done && i === 2 && (
              <svg viewBox="0 0 12 12" aria-hidden>
                {CHECK}
              </svg>
            )}
          </i>
        </Fragment>
      ))}
    </span>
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
