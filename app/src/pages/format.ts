// Pure light-state and status-label helpers for Home and Post pages.
// Follows contract/README.md:
// - a session working -> "work"
// - a post done -> its moderator "done"
// - everything else -> "rest"
// - in the home list, doing with nobody working is "rest"
import type { Id, Post, Session } from "@quattro/contract";
import { type Light } from "@quattro/kit";

/** Moderator avatar light on the home list (`doing` with nobody working is `rest`). */
export function homeModeratorLight(post: Post): Light {
  if (post.state === "done") return "done";
  if (post.working.length > 0) return "work";
  return "rest";
}

/** Member avatar light inside an open post. */
export function postMemberLight(post: Post, session: Session | undefined, memberId: Id): Light {
  if (session?.state === "working") return "work";
  if (post.state === "done" && memberId === post.moderator) return "done";
  return "rest";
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
  },
): string {
  if (session?.state === "working") return nowLine?.trim() || labels.working;
  if (session?.state === "queued") return labels.queued;
  if (session?.state === "halted") return labels.halted;
  if (session?.state === "failed") return session.error ? labels.failedWith(session.error) : labels.failed;
  if (post.state === "done" && (!session || session.member === post.moderator)) return labels.solved;
  return labels.resting;
}
