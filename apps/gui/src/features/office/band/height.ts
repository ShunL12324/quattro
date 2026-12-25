// How high the office band is. The chat below it reads this at every change, to keep its messages where they are, so it
// is told at once and draws nothing for it.
const KEY = "quattro.officeHeight";
const SHARE = 0.27;
const LEAST = 150;
/** Without 3D: a row of heads with their names. */
const FLAT = 112;

const read = () => {
  const n = Number(localStorage.getItem(KEY));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
/** What the boss dragged it to; 0: about a quarter. */
let chosen = read();
let height = 0;
const listeners = new Set<() => void>();

export const bandHeight = () => height;
export function onBandHeight(told: () => void) {
  listeners.add(told);
  return () => void listeners.delete(told);
}
export function chooseHeight(px: number) {
  chosen = px;
  if (px) localStorage.setItem(KEY, String(Math.round(px)));
  else localStorage.removeItem(KEY);
}
/** The height in a column of this height, and how far it can be dragged. */
export function heightIn(column: number, flat: boolean, wish = chosen) {
  if (flat) return { height: FLAT, least: FLAT, most: FLAT };
  const most = Math.max(LEAST, Math.round(column * 0.6));
  return { height: Math.min(most, Math.max(LEAST, Math.round(wish || column * SHARE))), least: LEAST, most };
}
export function setBandHeight(px: number) {
  if (px === height) return;
  height = px;
  if (px) document.documentElement.style.setProperty("--floor", `${px}px`);
  else document.documentElement.style.removeProperty("--floor");
  for (const told of listeners) told();
}
