// A room and who sits in it. How it is drawn stays behind this component: it gets people and what they do, and says
// who was clicked. The member list beside it says the same in words, so the drawing is hidden from screen readers.
import { type CSSProperties, memo, useEffect, useMemo, useRef } from "react";

import { Icon } from "../../design";
import { type Doing } from "../../design/figures";
import { faces, layoutFor } from "./floor";
import { live } from "./live/live";
import { point } from "./point";
import { stills } from "./stills";

export interface Seated {
  name: string;
  figure: string;
  doing: Doing;
}

/** The live office, unless "off" is set by hand; where it cannot be drawn it is the pictures anyway (live/live.ts). */
const LIVE = localStorage.getItem("quattro.liveOffice") !== "off";
const painter = LIVE ? live : stills;

const at = (n: number) => Number(n.toFixed(3));

export const Room = memo(function Room({
  id,
  people,
  team = 0,
  known = true,
  onOpen,
  hint,
}: {
  /** The project or thread it is the room of. */
  id: number;
  people: Seated[];
  /** How many could be in it: the room's height is theirs, so people coming and going move nothing below it. */
  team?: number;
  /** Are its members loaded? Before that it is no empty room that they come into: they were here. */
  known?: boolean;
  onOpen?: (name: string) => void;
  /** What a figure's hint says, read when it is pointed at. */
  hint?: (name: string) => string;
}) {
  const count = people.length;
  const { layout, floor } = useMemo(() => {
    const p = layoutFor(count, LIVE);
    return {
      layout: p,
      floor: faces(p.plan).map((f) => ({ ...f, points: f.corners.map((c) => c.map(at).join()).join(" ") })),
    };
  }, [count]);
  const { box, seats } = layout;
  const height = useMemo(() => layoutFor(Math.max(team, count), LIVE).box.height, [team, count]);
  const figures = useRef<HTMLDivElement>(null);
  useEffect(() => (known ? painter : stills)(figures.current!, people, layout, id), [known, people, layout, id]);
  return (
    <div
      className={`office-room${count ? "" : " empty"}`}
      style={{ "--team-h": at(height) } as CSSProperties}
      aria-hidden="true"
    >
      <div className="office-stage" style={{ "--room-w": at(box.width), "--room-h": at(box.height) } as CSSProperties}>
        <svg viewBox={[box.left, box.top, box.width, box.height].map(at).join(" ")}>
          {floor.map((f, i) =>
            f.open ? (
              <polyline key={i} className={f.part} points={f.points} />
            ) : (
              <polygon key={i} className={f.part} points={f.points} />
            ),
          )}
        </svg>
        <div ref={figures} className="office-figures" />
        {people.map((p, i) => (
          <span
            key={p.name}
            className={`office-figure ${p.doing}`}
            data-who={p.name}
            style={{ "--x": at(seats[i][0]), "--y": at(seats[i][1]) } as CSSProperties}
            {...(hint && { "data-tip": "" })}
            onPointerOver={hint && ((e) => e.currentTarget.setAttribute("aria-description", hint(p.name)))}
            onPointerEnter={(e) => point(e, p.name)}
            onPointerLeave={(e) => point(e, null)}
            onClick={onOpen && (() => onOpen(p.name))}
          >
            {p.doing === "stuck" && <i>!</i>}
            {p.doing === "wait" && (
              <i>
                <Icon name="clock" size={11} />
              </i>
            )}
          </span>
        ))}
      </div>
    </div>
  );
});
