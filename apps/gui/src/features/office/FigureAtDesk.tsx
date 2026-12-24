// One member at the desk, on its own page: the figure of the room, drawn by the same painter without the room.
import { useEffect, useRef } from "react";

import { type Member } from "../../lib/api";
import { FIGURE, type Layout } from "./floor";
import { doing } from "./seats";
import { stills } from "./stills";

const ALONE: Pick<Layout, "box" | "seats"> = {
  box: { left: 0, top: 0, width: FIGURE.size, height: FIGURE.size },
  seats: [[0, 0]],
};

export function FigureAtDesk({ figure, m }: { figure: string; m: Member }) {
  const host = useRef<HTMLDivElement>(null);
  const does = doing(m, 0) ?? "free";
  useEffect(() => stills(host.current!, [{ name: m.name, figure, doing: does }], ALONE), [m.name, figure, does]);
  return <div ref={host} className="profile-figure" aria-hidden="true" />;
}
