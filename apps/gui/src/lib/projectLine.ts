// What a project says of itself in one line: Headquarters' row, and the map while it has nothing to draw.
import type { TFunction } from "i18next";

import type { Group, Message } from "./api";
import { plain, shownName, triesAgainText } from "./format";
import { atWork, failedOf, projectOf, retryingOf, type Seen, standingOf, toBossOf } from "./threads";

interface Read {
  groups: Group[];
  asks: Record<number, Message[]>;
  seen: Seen;
}
type T = TFunction<["app", "common"]>;

const says = (t: T, who: string, text: string) => t("threads.line", { who, text });

const question = (s: Read, g: Group, t: T) => {
  const asks = s.asks[g.id];
  const text = asks?.[asks.length - 1]?.text;
  return text ? plain(text) : t("rail.decide");
};

/** Why not everybody is free although nobody works: somebody waits for the boss, failed, or is tried again. */
function held(s: Read, g: Group, t: T): string | undefined {
  if (g.waiting) return question(s, g, t);
  const failed = standingOf(g, s.seen) === "failed" && failedOf(g);
  if (failed) return says(t, shownName(failed), t("threads.failed"));
  const word = toBossOf(g, s.seen);
  if (word) return says(t, shownName(word.who), plain(word.text));
  const retrying = retryingOf(g);
  return retrying && says(t, shownName(retrying.name), triesAgainText(retrying.at));
}

/** What the project's own chat asks or lost comes first, then `draft`, who is at work, and what holds up any of its
 *  open threads. Everybody is free only when there is none of it. */
export function projectLine(s: Read, project: number, t: T, draft = ""): string {
  const main = s.groups.find((g) => g.id === project);
  if (main?.waiting) return question(s, main, t);
  if (main?.failed?.length)
    return says(t, main.failed.map(shownName).join(t("common:listSeparator")), t("threads.failed"));
  if (draft) return says(t, t("threads.draft"), draft);
  const count = atWork(s.groups, project).length;
  if (count) return t("office.nowWorking", { count });
  const threads = s.groups.filter((g) => g !== main && projectOf(g) === project && !g.closed_at && !g.draft);
  for (const g of main ? [main, ...threads] : threads) {
    const line = held(s, g, t);
    if (line) return line;
  }
  return t("office.allFree");
}
