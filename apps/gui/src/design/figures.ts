// The figures: who a member is, in the chat's pictures (design/figures, taken of the 3D view's figures by
// scripts/portraits.mjs) and in the 3D view alike.
const files = import.meta.glob<string>("../../../../design/figures/*.webp", {
  eager: true,
  query: "?url&no-inline",
  import: "default",
});
const heads = Object.fromEntries(
  Object.entries(files).map(([file, url]) => [file.replace(/^.*\/|\.webp$/g, ""), url]),
);

export const headOf = (figure: string) => heads[figure];

const LEAD = "lin";
// (the daemon has the same two lists, store/figures.rs: the second is given out when the first is)
const FIRST = ["bo", "chen", "dawei", "fang", "hao", "jun", "mei", "rui", "tao", "xiaoyu", "yan"];
const THEN = [
  ...["bow", "flower", "headphones", "cap", "rabbit", "feelers"],
  ...["wreath", "goggles", "glasses", "cook", "mushroom", "axolotl"],
];

/** Everyone there is to choose from. */
export const FIGURES = [LEAD, ...FIRST, ...THEN];

/** The figure a name gets: the lead's own, else one that is not taken for as long as there is one. */
export function figureFor(id: string, { lead = false, taken = [] as string[] } = {}): string {
  if (lead) return LEAD;
  // (more people than figures: another round, again without two the same in it)
  const times = (f: string) => taken.reduce((n, t) => n + (t === f ? 1 : 0), 0);
  const least = Math.min(...[...FIRST, ...THEN].map(times));
  const free = (figures: string[]) => figures.filter((f) => times(f) === least);
  const pool = free(FIRST).length ? free(FIRST) : free(THEN);
  let hash = 7;
  for (const c of id) hash = (Math.imul(hash, 31) + c.codePointAt(0)!) >>> 0;
  return pool[hash % pool.length];
}
