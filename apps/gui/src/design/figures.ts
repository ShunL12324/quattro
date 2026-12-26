// The figures of design/people: a person's face everywhere.
// (the pattern names the team, so that only its pictures are in the app; the folder holds more people)
const files = import.meta.glob<string>(
  "../../../../design/people/{lin,dawei,xiaoyu,hao,chen,yan,mei,jun,tao,rui,bo,fang}-head.webp",
  { eager: true, query: "?url&no-inline", import: "default" },
);
const heads = Object.fromEntries(
  Object.entries(files).map(([file, url]) => [file.replace(/^.*\/|-head\.webp$/g, ""), url]),
);

export const headOf = (figure: string) => heads[figure];

const LEAD = "lin";
const MEMBERS = Object.keys(heads)
  .filter((f) => f !== LEAD)
  .sort();

/** Everyone there is to choose from. */
export const FIGURES = [LEAD, ...MEMBERS];

/** The figure a name gets: the lead's own, else one that is not taken for as long as there is one. */
export function figureFor(id: string, { lead = false, taken = [] as string[] } = {}): string {
  if (lead) return LEAD;
  // (more people than figures: another round, again without two the same in it)
  const times = (f: string) => taken.reduce((n, t) => n + (t === f ? 1 : 0), 0);
  const least = Math.min(...MEMBERS.map(times));
  const pool = MEMBERS.filter((f) => times(f) === least);
  let hash = 7;
  for (const c of id) hash = (Math.imul(hash, 31) + c.codePointAt(0)!) >>> 0;
  return pool[hash % pool.length];
}
