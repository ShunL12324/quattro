// What the lists of changed files share: a file's status, a branch's commits, and a diff to open.
import i18n from "../../i18n";
import { type ChangeRoot, type Commit, type DiffText } from "../../lib/api";

/** An open diff target. Heading getters run on render so they follow a language switch. */
export interface OpenDiff {
  key: string;
  /** One file whose name is the title: the lines need not say it again. */
  oneFile?: boolean;
  title: () => string;
  /** What the title does not say: the folder, the branch, who and when. */
  sub: () => string;
  commits?: Commit[];
  load: () => Promise<DiffText>;
  reveal?: string;
}

/** git's one-letter status → the key of its name (`changes:status.<name>`). */
const STATUS = { M: "modified", A: "added", "?": "added", D: "deleted", R: "moved", U: "conflict" } as const;
export const statusOf = (s: string) => STATUS[s as keyof typeof STATUS];
export const statusLetter = (s: string) => (s === "?" ? "A" : s);

/** A path as its name and the folder it is in ("" at the top). */
export function splitPath(path: string) {
  const cut = path.replace(/[\\/]+$/, "").lastIndexOf("/") + 1;
  return { name: path.slice(cut), dir: path.slice(0, Math.max(0, cut - 1)) };
}

export function joinPath(dir: string, rel: string) {
  return `${dir.replace(/[\\/]+$/, "")}/${rel}`;
}

/** An older daemon lists at most 30 commits ahead and no total: 30 may then mean more. */
const AHEAD_LISTED = 30;

/** A root's commits not yet in its base, counted ("30+" when an older daemon gives no total). */
export function aheadCount(r: ChangeRoot, key: "ahead" | "commitCount") {
  const base = r.base ?? "";
  if (r.ahead_total !== undefined) return i18n.t(`changes:${key}`, { count: r.ahead_total, base });
  return r.ahead.length >= AHEAD_LISTED
    ? i18n.t(`changes:${key}`, { count: r.ahead.length, base, context: "more" })
    : i18n.t(`changes:${key}`, { count: r.ahead.length, base });
}
