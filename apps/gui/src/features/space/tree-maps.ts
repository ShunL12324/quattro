// The tree of each thread, kept: a thread looks the same among the others and when it is opened, and it is laid out
// again only when something changed that decides where a task stands.
import type { Job, Zone } from "../work/model";
import { buildTreeMap, sameLayout, type TreeMap, type TreeWords } from "./tree-map";

interface Kept {
  jobs: readonly Job[];
  /** What else the tree depends on. */
  key: string;
  map: TreeMap;
}

/** Threads whose trees are kept; the one looked at longest ago goes first. */
const MOST = 80;
const kept = new Map<number, Kept>();

export function treeOf(
  zone: Zone,
  viewportWidth: number,
  { uiSize, offCardAsk, resting }: Pick<TreeWords, "uiSize" | "offCardAsk" | "resting">,
): TreeMap {
  const words: TreeWords = { uiSize, offCardAsk, resting, goal: goalOf(zone), counted: zone.total > 0 };
  const key = JSON.stringify([viewportWidth, words]);
  const last = kept.get(zone.id);
  const isSame = last?.key === key && sameLayout(last.jobs, zone.steps);
  const now = isSame ? last : { jobs: zone.steps, key, map: buildTreeMap(zone.steps, viewportWidth, words) };
  kept.delete(zone.id);
  kept.set(zone.id, now);
  for (const id of kept.keys()) {
    if (kept.size <= MOST) break;
    kept.delete(id);
  }
  return now.map;
}

/** What the thread is for, as its goal says it. */
export const goalOf = (zone: Zone): string => zone.goal || zone.name;
