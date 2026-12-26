// Where the words stand over the floor: a tag over each head, a title at each thread's desks. No two lie on each
// other; where it is full a tag has only the name, or goes. The first in the list come first.
import { type GroupPlace, type PersonPlace } from "./floor";

export interface Size {
  /** Of the whole, and of the name alone. */
  full: number;
  short: number;
}
export interface Put {
  x: number;
  y: number;
  is: "full" | "short" | "none";
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const [TAG, TITLE] = [20, 24];
const AIR = 3;
/** So many words there are at most: the people are to be seen. */
const WORDS = 4;
/** So much of all the heads may be under a word, and of a single one that is not its own. */
const [MOST, THEIRS] = [0.36, 0.06];
/** Between a head and its tag. */
const OVER = 3;

export interface Head {
  name: string;
  /** The middle of it, and how large it is. */
  x: number;
  y: number;
  size: number;
  /** How much it is worth to see it. */
  worth: number;
}

export function putWords(
  { width, height }: { width: number; height: number },
  /** What is written there already. */
  taken: Box[],
  heads: Head[],
  people: (PersonPlace & { size: Size; urgent: boolean })[],
  groups: (GroupPlace & { width: number; people: number })[],
): { people: Map<string, Put>; groups: Map<string, Put> } {
  const boxes = [...taken];
  const fits = (b: Box) =>
    b.x >= 6 &&
    b.y >= 2 &&
    b.x + b.w <= width - 6 &&
    b.y + b.h <= height - 4 &&
    !boxes.some((o) => b.x < o.x + o.w + AIR && o.x < b.x + b.w + AIR && b.y < o.y + o.h + 1 && o.y < b.y + b.h + 1);
  /** How much of a head it hides, 0 to 1. */
  const over = (b: Box, { x, y, size }: Head) => {
    const wide = Math.min(b.x + b.w, x + size / 2) - Math.max(b.x, x - size / 2);
    const high = Math.min(b.y + b.h, y + size / 2) - Math.max(b.y, y - size / 2);
    return wide > 0 && high > 0 ? (wide * high) / size ** 2 : 0;
  };
  const hides = (b: Box) => heads.reduce((sum, h) => sum + over(b, h) * h.worth, 0);
  /** The best of these places, if it hides no more than so much. */
  const best = (places: (Box & { far: number })[], most: number) => {
    let found: Box | undefined;
    let least = Infinity;
    for (const b of places) {
      if (b.far >= least || !fits(b)) continue;
      const hidden = hides(b);
      if (hidden <= most && hidden + b.far < least) [found, least] = [b, hidden + b.far];
    }
    if (found) boxes.push(found);
    return found;
  };
  const result = { people: new Map<string, Put>(), groups: new Map<string, Put>() };
  const tag = (p: (typeof people)[number], sizes: readonly ("full" | "short")[]) => {
    for (const is of sizes) {
      const w = p.size[is];
      const places = [0, 9, TAG].flatMap((up, i) =>
        [0, -0.07, 0.07, -0.14, 0.14].map((side) => ({
          ...{ x: p.x - w / 2 + side * w, y: p.under === null ? p.y - TAG - OVER - up : p.under + up, w, h: TAG },
          far: i * 0.08 + Math.abs(side) * 0.2,
        })),
      );
      // (over somebody else it would look like their name)
      const own = places.filter((b) => heads.every((h) => h.name === p.name || over(b, h) < THEIRS));
      const at = best(own, MOST) ?? (p.urgent && is === "short" ? best(places, 2) : undefined);
      if (!at) continue;
      result.people.set(p.name, { x: at.x, y: at.y, is });
      return true;
    }
    return false;
  };
  const both = ["full", "short"] as const;
  let left = WORDS;
  const shown = people.filter((p) => p.shown > 0.05);
  const title = (g: (typeof groups)[number]) => {
    const middle = (g.left + g.right - g.width) / 2;
    const xs = [middle, g.left, g.right - g.width, g.left - g.width / 2, g.right - g.width / 2];
    const places = [2, -12, 14].flatMap((down, i) =>
      xs.map((x, n) => ({
        ...{ x: Math.max(6, Math.min(width - 6 - g.width, x)), y: Math.min(height - TITLE - 5, g.bottom + down) },
        ...{ w: g.width, h: TITLE, far: i * 0.05 + n * 0.03 },
      })),
    );
    const at = best(places, MOST);
    if (!at) return;
    result.groups.set(g.id, { x: at.x, y: at.y, is: "full" });
    left--;
  };
  // first who needs a look, then the threads several people are at, then everybody else at work
  for (const p of shown) if (p.urgent && left > 0 && tag(p, both)) left--;
  const near = groups.filter((g) => g.shown > 0.05);
  for (const g of near) if (left > 0 && g.people > 1) title(g);
  for (const p of shown) if (!p.urgent && left > 0 && tag(p, both)) left--;
  for (const g of near) if (left > 0 && g.people === 1) title(g);
  for (const p of people) if (!result.people.has(p.name)) result.people.set(p.name, { x: p.x, y: p.y, is: "none" });
  for (const g of groups) if (!result.groups.has(g.id)) result.groups.set(g.id, { x: 0, y: 0, is: "none" });
  return result;
}
