// Where every card is at this moment: at rest where it belongs, and after a change on its way there.
import { useLayoutEffect, useRef, useState } from "react";

import { between, type Placed, type Spots } from "./place";
import type { NodeId } from "./plan";

const MOVE = 750;
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const alike = (a: Spots, b: Spots) =>
  a.size === b.size &&
  [...b].every(([id, s]) => {
    const o = a.get(id);
    return o?.x === s.x && o.y === s.y && o.w === s.w && o.h === s.h && o.seen === s.seen;
  });

/** With another `frame` (before and after the cards are measured), or when nothing may move, everything is there at once. */
export function useShown(target: Placed, frame: string, still: boolean, folds: (id: NodeId) => boolean): Placed {
  const [shown, setShown] = useState(target);
  const at = useRef({ shown: target, target, frame });
  useLayoutEffect(() => {
    const was = at.current;
    const put = (placed: Placed) => {
      at.current.shown = placed;
      setShown(placed);
    };
    const jump = still || was.frame !== frame;
    at.current = { shown: was.shown, target, frame };
    if (jump || alike(was.shown.spots, target.spots)) {
      put(target);
      return undefined;
    }
    const from = was.shown;
    const begin = performance.now();
    let next = 0;
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, now - begin) / MOVE);
      put(k < 1 ? between(from, target, ease(k), folds) : target);
      if (k < 1) next = requestAnimationFrame(step);
    };
    next = requestAnimationFrame(step);
    return () => cancelAnimationFrame(next);
  }, [target, frame, still, folds]);
  return shown;
}
