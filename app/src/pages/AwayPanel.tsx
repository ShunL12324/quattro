// Above a post: what happened while the boss was away. Beside it: what the post used so far.
import type { Id, Member, Ms, Post, Question } from "@quattro/contract";
import { Ask, Away, AwayItem, SideSection, type Stage, Usage, UsageTotal } from "@quattro/kit";
import { useCallback, useMemo, useState } from "react";

import {
  openPost,
  type Text,
  useActions,
  useAway,
  usePost,
  usePostComments,
  usePostQuestions,
  usePostSessions,
  usePostWorks,
  useProject,
  whyNot,
} from "../hooks.tsx";
import { type AwayFact, awayFacts, firstLine, usageOf } from "./away.ts";
import { stoppedWhy, toYou } from "./format.ts";

/** Where jumps go that are not to a comment. */
export const HEAD_ID = "post-head";
export const STOPPED_ID = "post-stopped";

/** Brings it into view, by its beginning if it is higher than the window. */
export function jumpTo(el: HTMLElement): void {
  const height = el.closest("[data-scroll]")?.clientHeight ?? window.innerHeight;
  el.scrollIntoView?.({ block: el.offsetHeight > height ? "start" : "center" });
}

/** So many files are named before the rest is asked for; fewer when many things have files. */
const FILES_SHOWN = 6;
const FILES_SHOWN_OF_MANY = 2;
const MANY_WITH_FILES = 3;

/** So many things are told before the rest is asked for. What waits for the boss is always told. */
const FACTS_SHOWN = 8;

const STAGE: Record<AwayFact["kind"], Stage> = {
  asks: "asking",
  stopped: "asking",
  solved: "done",
  joined: "done",
  did: "done",
  toMerge: "review",
  dropped: "waiting",
  committed: "done",
  said: "doing",
};

function Fact({
  fact,
  filesShown,
  post,
  question,
  projectMissing,
  memberById,
  onMarkAnswered,
  onUnmarkAnswered,
  t,
}: {
  fact: AwayFact;
  filesShown: number;
  post: Post;
  question?: Question;
  projectMissing: boolean;
  memberById: ReadonlyMap<Id, Member>;
  onMarkAnswered: (id: Id) => void;
  onUnmarkAnswered: (id: Id) => void;
  t: Text;
}) {
  const actions = useActions();
  const [all, setAll] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const { to } = fact;
  const other = usePost("post" in to ? to.post : null);
  const title = fact.title ?? "";
  const what = {
    asks: fact.answered ? t.away.answered : t.away.asks,
    stopped: t.away.stopped,
    solved: t.away.solved,
    joined: t.away.joined,
    did: t.away.did(title),
    toMerge: t.away.toMerge(title),
    dropped: t.away.dropped(title),
    committed: t.away.committed,
    said: t.away.said(fact.count ?? 0),
  }[fact.kind];
  const line =
    fact.kind === "stopped"
      ? stoppedWhy(post.error, t.stop, projectMissing).line
      : fact.line && toYou(firstLine(fact.line), t.boss);

  const files = fact.files ?? [];
  const shown = all ? files : files.slice(0, filesShown);
  const left = files.length - shown.length + (fact.unnamed ?? 0);
  // (those without a name can only be counted)
  const more =
    left > 0
      ? { label: t.away.moreFiles(left), onClick: shown.length < files.length ? () => setAll(true) : undefined }
      : undefined;

  const handlePickOption = useCallback(
    (at: number) => {
      if (!question) return;
      setPickError(null);
      onMarkAnswered(question.id);
      void actions.answer(question.id, at, null).catch((err) => {
        onUnmarkAnswered(question.id);
        setPickError(whyNot(err, t));
      });
    },
    [actions, onMarkAnswered, onUnmarkAnswered, question, t],
  );

  const isOpenQuestion = question?.state === "open";
  const showAsk =
    fact.kind === "asks" &&
    question !== undefined &&
    question.options.length > 0 &&
    (isOpenQuestion || (question.state === "answered" && question.picked !== null));
  const extra =
    showAsk || pickError ? (
      <>
        {showAsk && question && (
          <Ask
            options={question.options}
            best={question.best !== null ? { at: question.best, label: t.post.best } : undefined}
            picked={question.picked !== null ? { at: question.picked, label: t.post.picked } : undefined}
            closed={!isOpenQuestion}
            onPick={handlePickOption}
          />
        )}
        {pickError && <p role="alert">{pickError}</p>}
      </>
    ) : undefined;

  const handleOpen = () => {
    if ("comment" in to) openPost(post.project, post.n, to.comment);
    else if ("post" in to) {
      if (other) openPost(other.project, other.n);
    } else {
      const id = to.place === "head" ? HEAD_ID : STOPPED_ID;
      const el = document.getElementById(id);
      if (el) jumpTo(el);
    }
  };

  return (
    <AwayItem
      stage={fact.answered ? "done" : STAGE[fact.kind]}
      who={fact.by.length ? t.away.names(fact.by.map((id) => memberById.get(id)?.name ?? "?")) : undefined}
      what={what}
      line={line || undefined}
      files={shown}
      more={more}
      extra={extra}
      onOpen={handleOpen}
    />
  );
}

export function AwayPanel({
  post,
  openedSeenAt,
  memberById,
  t,
}: {
  post: Post;
  openedSeenAt: Ms | null | undefined;
  memberById: ReadonlyMap<Id, Member>;
  t: Text;
}) {
  const projectMissing = useProject(post.project)?.missing ?? false;
  const comments = usePostComments(post.id);
  const works = usePostWorks(post.id);
  const questions = usePostQuestions(post.id);
  const sessions = usePostSessions(post.id);
  const time = useAway(post.id, openedSeenAt);
  const [open, setOpen] = useState(true);
  const [answeredHere, setAnsweredHere] = useState<ReadonlySet<Id>>(() => new Set());

  const handleMarkAnswered = useCallback((id: Id) => {
    setAnsweredHere((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const handleUnmarkAnswered = useCallback((id: Id) => {
    setAnsweredHere((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const questionById = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);
  const [all, setAll] = useState(false);
  const facts = useMemo(
    () =>
      openedSeenAt === undefined ? [] : awayFacts(post, { comments, works, questions, sessions }, time, answeredHere),
    [answeredHere, comments, openedSeenAt, post, questions, sessions, time, works],
  );

  if (!facts.length) return null;
  const waiting = facts.filter((f) => STAGE[f.kind] === "asking").length;
  const shown = all ? facts : facts.slice(0, Math.max(FACTS_SHOWN, waiting));
  const left = facts.length - shown.length;
  const many = facts.filter((f) => f.files?.length).length > MANY_WITH_FILES;
  return (
    <Away
      title={t.away.title}
      open={open}
      toggle={open ? t.away.fold : t.away.unfold}
      onToggle={() => setOpen((was) => !was)}
      more={left > 0 ? { label: t.away.more(left), onClick: () => setAll(true) } : undefined}
    >
      {shown.map((fact) => (
        <Fact
          key={fact.key}
          fact={fact}
          filesShown={many ? FILES_SHOWN_OF_MANY : FILES_SHOWN}
          post={post}
          question={fact.question !== undefined ? questionById.get(fact.question) : undefined}
          projectMissing={projectMissing}
          memberById={memberById}
          onMarkAnswered={handleMarkAnswered}
          onUnmarkAnswered={handleUnmarkAnswered}
          t={t}
        />
      ))}
    </Away>
  );
}

export function UsageSection({ postId, memberById, t }: { postId: Id; memberById: ReadonlyMap<Id, Member>; t: Text }) {
  const sessions = usePostSessions(postId);
  const { rows, fresh, cached } = useMemo(() => usageOf(sessions), [sessions]);
  if (!rows.length) return null;
  const amount = t.usage.amount;
  return (
    <SideSection title={t.usage.title}>
      <UsageTotal
        amount={t.usage.total(amount(fresh))}
        title={cached > 0 ? t.usage.reread(amount(cached)) : undefined}
      />
      {rows.map((r) => {
        const share = fresh > 0 ? r.fresh / fresh : 0;
        return (
          <Usage
            key={r.id}
            name={memberById.get(r.member)?.name ?? "?"}
            amount={amount(r.fresh)}
            share={share}
            title={`${t.usage.share(share)} · ${t.usage.parts(amount(r.input), amount(r.output), amount(r.cached))}`}
          />
        );
      })}
    </SideSection>
  );
}
