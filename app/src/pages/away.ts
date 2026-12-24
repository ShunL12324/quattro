// What happened in a post while the boss was away, worked out from its rows: facts only, nothing is summed up.
import type { Comment, Id, Ms, Post, Question, Session, Work } from "@quattro/contract";

import { isCommentFresh } from "./format.ts";

/** After `from` (`null`: the boss was never here), up to `to` (`null`: until now). */
export interface AwayTime {
  readonly from: Ms | null;
  readonly to: Ms | null;
}

/** Where a click goes: a comment, the head of the post, the line that says why it stopped, or another post. */
export type AwayTarget = { comment: Id } | { place: "head" | "stopped" } | { post: Id };

export interface AwayFact {
  readonly key: string;
  readonly kind: "asks" | "stopped" | "solved" | "joined" | "did" | "toMerge" | "dropped" | "committed" | "said";
  /** Who did it. */
  readonly by: readonly Id[];
  /** The piece's title. */
  readonly title?: string;
  /** Markdown, or how it ended in one line. */
  readonly line?: string;
  /** The question's id, for `asks`. */
  readonly question?: Id;
  /** True when the boss just answered this question inside the away panel. */
  readonly answered?: boolean;
  readonly files?: readonly string[];
  /** Files that changed besides, whose names were not kept. */
  readonly unnamed?: number;
  readonly count?: number;
  readonly to: AwayTarget;
}

export function isAway(at: Ms | null, { from, to }: AwayTime): boolean {
  return at !== null && (from === null || at > from) && (to === null || at <= to);
}

/** Empty when nothing new came. Else first what waits for the boss (also from before), then what is new. */
export function awayFacts(
  post: Post,
  rows: {
    comments: readonly Comment[];
    works: readonly Work[];
    questions: readonly Question[];
    sessions: readonly Session[];
  },
  time: AwayTime,
  keepQuestions?: ReadonlySet<Id>,
): AwayFact[] {
  const byId = new Map(rows.comments.map((c) => [c.id, c]));
  const news: AwayFact[] = [];
  const listedComments = new Set<Id>();

  if (isAway(post.done_at, time)) {
    const by = [post.moderator];
    if (post.joined !== null) news.push({ key: "joined", kind: "joined", by, to: { post: post.joined } });
    else news.push({ key: "solved", kind: "solved", by, to: { place: "head" } });
  }

  const ended = rows.works.filter((w) => isAway(w.done_at, time));
  for (const w of ended.sort((a, b) => (a.done_at ?? 0) - (b.done_at ?? 0) || a.id - b.id)) {
    listedComments.add(w.id);
    // (what is merged is with the post's other pieces, and in the project once the post is solved)
    const branch = w.branch?.merged ? w.branch : null;
    news.push({
      key: `w${w.id}`,
      kind: w.dropped ? "dropped" : w.state === "review" ? "toMerge" : "did",
      by: w.dropped ? [] : [w.owner],
      title: w.title,
      files: branch?.paths,
      // (all of them without a name: from before names were kept)
      unnamed: branch?.paths.length ? branch.files - branch.paths.length : 0,
      to: { comment: w.id },
    });
  }

  for (const s of rows.sessions) {
    const files = s.changed.filter((f) => isAway(f.at, time));
    if (!files.length) continue;
    // (what it said once it had committed tells about it)
    const last = files[files.length - 1].at;
    const its = rows.comments.filter((c) => c.author === s.member);
    const about = its.find((c) => c.created_at >= last) ?? its.at(-1);
    news.push({
      key: `s${s.id}`,
      kind: "committed",
      by: [s.member],
      files: files.map((f) => f.path),
      to: about ? { comment: about.id } : { place: "head" },
    });
  }

  const freshComments = rows.comments.filter((c) => isCommentFresh(c, time.from) && isAway(c.created_at, time));
  if (!news.length && !freshComments.length) return [];

  const waits: AwayFact[] = rows.questions
    .filter((q) => q.state === "open" || (keepQuestions?.has(q.id) && q.state === "answered" && q.picked !== null))
    .map((q) => {
      listedComments.add(q.id);
      const asked = byId.get(q.id);
      const by = asked?.author != null ? [asked.author] : [];
      return {
        key: `q${q.id}`,
        kind: "asks",
        by,
        line: asked?.body,
        question: q.id,
        answered: q.state !== "open",
        to: { comment: q.id },
      };
    });
  if (post.state === "halted") waits.push({ key: "stopped", kind: "stopped", by: [], to: { place: "stopped" } });

  const said = freshComments.filter((c) => !listedComments.has(c.id));
  if (said.length) {
    const by = [...new Set(said.flatMap((c) => (c.author === null ? [] : [c.author])))];
    news.push({ key: "said", kind: "said", by, count: said.length, to: { comment: said[0].id } });
  }

  return [...waits, ...news];
}

/** What a post used, by member, most first. What was read again from the cache is much and cheap: kept apart. */
export function usageOf(sessions: readonly Session[]) {
  const rows = sessions
    .map(({ id, member, tokens }) => ({ id, member, ...tokens, fresh: tokens.input + tokens.output }))
    .filter((r) => r.fresh > 0 || r.cached > 0)
    .sort((a, b) => b.fresh - a.fresh || a.id - b.id);
  const sum = (of: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + of(r), 0);
  return { rows, fresh: sum((r) => r.fresh), cached: sum((r) => r.cached) };
}

/** The first line of a text that says something, without its marks. */
export function firstLine(markdown: string, max = 160): string {
  // (a line that only opens code says its language)
  const said = markdown.split("\n").filter((l) => !/^\s*(?:```|~~~)/.test(l));
  const lines = said.map((l) =>
    l
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)+/, "")
      // (`__` stays: `__init__.py` is a name)
      .replace(/\*\*|`|~~/g, "")
      .trim(),
  );
  const line = lines.find((l) => /[\p{L}\p{N}]/u.test(l)) ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}
