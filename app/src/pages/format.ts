// Pure light-state, title-rule, work-line, branch-sum, fresh, and status-label helpers for Home and Post.
// Follows contract/README.md:
// - a session working -> "work"
// - a post done -> its moderator "done"
// - a post asking -> its moderator "ask"
// - everything else -> "rest"
// - in the home list, doing with nobody working is "rest"
// - a piece's owner lights "work" while working on that piece, "done" when it is done, else "rest"
// - PostHead gets no title while the text begins with it
import type { Comment, Id, Ms, Post, PostState, Session, Work } from "@quattro/contract";
import { type Light, type Tone } from "@quattro/kit";

/** Maps `PostState` to kit `Tone`: `asking` & `halted` both group under 等你 (`asking`). */
export function postTone(state: PostState): Tone {
  if (state === "asking" || state === "halted") return "asking";
  if (state === "done") return "done";
  return "doing";
}

/** Moderator avatar light on the home list (`asking` -> `ask`, `done` -> `done`, working -> `work`, else `rest`). */
export function homeModeratorLight(post: Post): Light {
  if (post.state === "asking") return "ask";
  if (post.state === "done") return "done";
  if (post.working.length > 0) return "work";
  return "rest";
}

/** Member avatar light inside an open post. */
export function postMemberLight(post: Post, session: Session | undefined, memberId: Id): Light {
  if (memberId === post.moderator && post.state === "asking") return "ask";
  if (session?.state === "working") return "work";
  if (post.state === "done" && memberId === post.moderator) return "done";
  return "rest";
}

/** Piece-of-work owner avatar light (`work` while working on that piece, `done` when done, else `rest`). */
export function workOwnerLight(work: Pick<Work, "id" | "state">, ownerSession: Session | undefined): Light {
  if (ownerSession?.state === "working" && ownerSession.work === work.id) return "work";
  if (work.state === "done") return "done";
  return "rest";
}

/** Whether a member's comment arrived after the `seen_at` snapshot taken when opening the post. */
export function isCommentFresh(comment: Pick<Comment, "author" | "created_at">, openedSeenAt: Ms | null): boolean {
  if (comment.author === null) return false;
  return openedSeenAt === null || comment.created_at > openedSeenAt;
}

/** Whether a folded piece of work has any fresh member comment inside it. */
export function workHasFresh(latestMemberAt: Ms | undefined, openedSeenAt: Ms | null): boolean {
  if (latestMemberAt === undefined) return false;
  return openedSeenAt === null || latestMemberAt > openedSeenAt;
}

/** `PostHead` gets no `title` while the post body begins with it (before the moderator gives a separate title). */
export function postHeadTitle(post: Pick<Post, "title" | "body">): string | undefined {
  const title = post.title.trim();
  if (!title) return undefined;
  const stem = title.endsWith("…") && title.length > 1 ? title.slice(0, -1).trimEnd() : title;
  if (stem && post.body.trimStart().startsWith(stem)) return undefined;
  return post.title;
}

const QUOTA_RE = /\b(usage|rate|session|weekly) limit|hit your limit|quota|usageLimitExceeded/i;

/** Whether an engine error reports a used-up quota or usage limit. */
export function isQuotaError(error: string | null): boolean {
  return error !== null && QUOTA_RE.test(error);
}

/** Why a stopped post stopped, in one line. An engine's own words stay, but for the one reason that passes by itself. */
export function stoppedWhy(
  error: string | null,
  labels: { stopped: string; quota: string; missing: string; because: (why: string) => string },
  missing = false,
): { line: string; quota: boolean } {
  if (missing) return { line: labels.because(labels.missing), quota: false };
  if (error === null) return { line: labels.stopped, quota: false };
  const quota = isQuotaError(error);
  return { line: labels.because(quota ? labels.quota : error), quota };
}

/** One line for a `doing` post waiting to try again by itself (`retry_at`). */
export function retryWhy(
  error: string | null,
  retryAt: Ms,
  labels: {
    away: (when: string) => string;
    quota: (when: string) => string;
    formatWhen: (ms: Ms, now?: Ms) => string;
  },
  now?: Ms,
): { line: string; quota: boolean } {
  const quota = isQuotaError(error);
  const when = labels.formatWhen(retryAt, now);
  return { line: quota ? labels.quota(when) : labels.away(when), quota };
}

/** A plain line, where members call the boss by name. A call it begins with is left out: whose turn it is shows already. */
export function toYou(line: string, you: string): string {
  return line.replace(/^\s*@boss\b[\s,，:：、]*(?=\S)/, "").replace(/@boss\b/g, `@${you}`);
}

/** One-line summary for a `Work`: `result` if set; for `waiting`, the titles it waits for; else `last`. */
export function workLine(
  work: Pick<Work, "state" | "result" | "after" | "last">,
  workById: ReadonlyMap<Id, Pick<Work, "title" | "state">>,
  waitingFor: (titles: readonly string[]) => string,
  you: string,
): string | undefined {
  const result = work.result?.trim();
  if (result) return result;
  if (work.state === "waiting" && work.after.length > 0) {
    const pendingTitles: string[] = [];
    const allTitles: string[] = [];
    for (const depId of work.after) {
      const dep = workById.get(depId);
      if (!dep) continue;
      allTitles.push(dep.title);
      if (dep.state !== "done") pendingTitles.push(dep.title);
    }
    const titles = pendingTitles.length > 0 ? pendingTitles : allTitles;
    if (titles.length > 0) return waitingFor(titles);
  }
  const lastText = work.last?.text.trim();
  return lastText ? toYou(lastText, you) : undefined;
}

/** Whether a branch carries any non-zero change to display. */
export function hasBranchChange(branch: Work["branch"]): branch is NonNullable<Work["branch"]> {
  return branch !== null && (branch.files > 0 || branch.added > 0 || branch.removed > 0);
}

/** Sum of files / added / removed across all branches of a post; `null` when nothing changed. */
export function sumBranches(
  works: Iterable<Pick<Work, "branch">>,
): { files: number; added: number; removed: number } | null {
  let files = 0;
  let added = 0;
  let removed = 0;
  let hasAny = false;
  for (const w of works) {
    if (!hasBranchChange(w.branch)) continue;
    files += w.branch.files;
    added += w.branch.added;
    removed += w.branch.removed;
    hasAny = true;
  }
  return hasAny ? { files, added, removed } : null;
}

/** One-line status text for a `Person` in the post sidebar. */
export function personDoing(
  post: Post,
  session: Session | undefined,
  nowLine: string | null | undefined,
  labels: {
    working: string;
    queued: string;
    resting: string;
    halted: string;
    failed: string;
    failedWith: (reason: string) => string;
    solved: string;
    waits: string;
  },
): string {
  if (session?.state === "working") return nowLine?.trim() || labels.working;
  if (session?.state === "queued") return labels.queued;
  if (session?.state === "halted") return labels.halted;
  if (session?.state === "failed") return session.error ? labels.failedWith(session.error) : labels.failed;
  if (post.state === "done" && (!session || session.member === post.moderator)) return labels.solved;
  if (session?.member === post.moderator) {
    if (post.state === "asking") return labels.waits;
    if (post.state === "halted") return labels.halted;
  }
  return labels.resting;
}
