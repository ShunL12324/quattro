// How high the words of every card are, read from the page itself: it knows its fonts and where a line breaks.
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { NodeId } from "./plan";

export interface Size {
  h: number;
  /** The middle and the height of every step, from the top of the card. */
  rows: readonly { at: number; h: number }[];
}
export type Sizes = ReadonlyMap<NodeId, Size>;

/** What keeps to the slanted edges of its card when that leans back: each in one piece. */
const LEANS = ".gm-title, .gm-status, .gm-steps > li, .gm-foot, .gm-much";

/** Everything in a card learns how far it is below the card's middle (glassmap.css moves it by that). */
function tellPlaces(el: HTMLElement) {
  const middle = el.offsetHeight / 2;
  for (const one of el.querySelectorAll<HTMLElement>(LEANS))
    one.style.setProperty("--at", `${Math.round(one.offsetTop + one.offsetHeight / 2 - middle)}px`);
}

const read = (el: HTMLElement): Size => ({
  h: el.offsetHeight,
  rows: [...el.querySelectorAll<HTMLElement>(".gm-steps > li")].map((li) => ({
    at: li.offsetTop + li.offsetHeight / 2,
    h: li.offsetHeight,
  })),
});
const nodeOf = (el: HTMLElement): NodeId => (el.dataset.node === "goal" ? "goal" : Number(el.dataset.node));
const same = (a: Size | undefined, b: Size) =>
  a?.h === b.h &&
  a.rows.length === b.rows.length &&
  a.rows.every((r, i) => r.at === b.rows[i].at && r.h === b.rows[i].h);

/** `words` goes to every card as its ref. */
export function useSizes(): { sizes: Sizes; words: (el: HTMLDivElement | null) => (() => void) | undefined } {
  const [sizes, setSizes] = useState<Sizes>(() => new Map());
  const els = useRef(new Set<HTMLElement>());
  const observer = useRef<ResizeObserver | null>(null);
  const measure = useCallback(() => {
    setSizes((old) => {
      els.current.forEach(tellPlaces);
      const now = new Map([...els.current].map((el) => [nodeOf(el), read(el)] as const));
      return now.size === old.size && [...now].every(([id, size]) => same(old.get(id), size)) ? old : now;
    });
  }, []);
  const words = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return undefined;
      observer.current ??= new ResizeObserver(measure);
      els.current.add(el);
      observer.current.observe(el);
      return () => {
        els.current.delete(el);
        observer.current?.unobserve(el);
      };
    },
    [measure],
  );
  // (after every change of the page, before it is seen; most of the time nothing is different)
  useLayoutEffect(measure);
  return { sizes, words };
}
