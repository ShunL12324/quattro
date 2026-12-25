// The figures of design/people: a person's face everywhere, and the person at a desk in a room.
// (the pattern names the team, so that only its pictures are in the app; the folder holds more people)
const files = import.meta.glob<string>(
  [
    "../../../../design/people/{lin,dawei,xiaoyu,hao,chen,yan,mei,jun,tao,rui,bo,fang}-{head,working,waiting,idle,error}.webp",
    "../../../../design/people/desk-empty.webp",
  ],
  { eager: true, query: "?url&no-inline", import: "default" },
);
const pictures = Object.fromEntries(
  Object.entries(files).map(([file, url]) => [file.replace(/^.*\/|\.webp$/g, ""), url]),
);

/** What a figure does. `free`: nothing to do right now. */
export type Doing = "work" | "ask" | "stuck" | "wait" | "free";
const CLIP: Record<Doing, string> = { work: "working", ask: "waiting", stuck: "error", wait: "idle", free: "idle" };

export const pictureOf = (figure: string, doing: Doing) => pictures[`${figure}-${CLIP[doing]}`];
export const headOf = (figure: string) => pictures[`${figure}-head`];
export const EMPTY_DESK = pictures["desk-empty"];

const LEAD = "lin";
const MEMBERS = Object.keys(pictures)
  .filter((p) => p.endsWith("-head"))
  .map((p) => p.slice(0, -"-head".length))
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
