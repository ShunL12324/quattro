// One member at the desk, on its own page.
import { useEffect, useRef } from "react";

import { type Member } from "../../lib/api";
import { doing } from "./seats";
import { still } from "./stills";

export function FigureAtDesk({ figure, m }: { figure: string; m: Member }) {
  const host = useRef<HTMLDivElement>(null);
  const does = doing(m);
  useEffect(() => still(host.current!, figure, does), [figure, does]);
  return <div ref={host} className="profile-figure" aria-hidden="true" />;
}
