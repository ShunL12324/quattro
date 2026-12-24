// A room and who sits in it. How it is drawn stays behind this component: it gets people and what they do, and says
// who was clicked. The member list beside it says the same in words, so the drawing is hidden from screen readers.
import { type CSSProperties, memo, type PointerEvent, useEffect, useMemo, useRef } from "react";

import { Icon } from "../../design";
import { type Doing, EMPTY_DESK, pictureOf } from "../../design/figures";
import { bounds, faces, FIGURE, plan, project } from "./floor";
import { play } from "./strips";

export interface Seated {
  name: string;
  figure: string;
  doing: Doing;
}

const at = (n: number) => Number(n.toFixed(3));

export const Room = memo(function Room({ people, onOpen }: { people: Seated[]; onOpen: (name: string) => void }) {
  const count = people.length;
  const { room, box, floor } = useMemo(() => {
    const p = plan(count);
    return { room: p, box: bounds(p), floor: faces(p) };
  }, [count]);
  return (
    <div className={`office-room${count ? "" : " empty"}`} aria-hidden="true">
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
        {room.desks.map((desk, i) => {
          const [x, y] = project(desk);
          const place = {
            "--x": at(x - box.left - FIGURE.size * FIGURE.x),
            "--y": at(y - box.top - FIGURE.size * FIGURE.y),
          } as CSSProperties;
          const p = people[i];
          return p ? (
            <Figure key={p.name} p={p} place={place} offset={(i * 3) % 10} onOpen={onOpen} />
          ) : (
            <span key={i} className="office-figure" style={place}>
              <img src={EMPTY_DESK} alt="" draggable={false} />
            </span>
          );
        })}
      </div>
    </div>
  );
});

function Figure({
  p,
  place,
  offset,
  onOpen,
}: {
  p: Seated;
  place: CSSProperties;
  offset: number;
  onOpen: (name: string) => void;
}) {
  const strip = useRef<HTMLImageElement>(null);
  const moves = p.doing === "work";
  useEffect(() => {
    const el = strip.current;
    if (!el || !moves) return;
    const stop = play(el, offset);
    return () => {
      stop();
      el.style.transform = "";
    };
  }, [moves, offset]);
  return (
    <span
      className={`office-figure ${p.doing}`}
      data-who={p.name}
      style={place}
      onPointerEnter={(e) => point(e, p.name)}
      onPointerLeave={(e) => point(e, null)}
      onClick={() => onOpen(p.name)}
    >
      <img ref={strip} src={pictureOf(p.figure, p.doing)} alt="" draggable={false} />
      {p.doing === "stuck" && <i>!</i>}
      {p.doing === "wait" && (
        <i>
          <Icon name="clock" size={11} />
        </i>
      )}
    </span>
  );
}

/** A figure and its line in the list point at each other. Marked on the elements themselves: a pointer passing over
 *  40 lines renders nothing. */
export function point(e: PointerEvent, name: string | null) {
  const team = e.currentTarget.closest(".team-surface");
  for (const el of team?.querySelectorAll<HTMLElement>("[data-who]") ?? [])
    el.classList.toggle("pointed", el.dataset.who === name);
  team?.querySelector(".office-room")?.classList.toggle("pointing", name !== null);
}
