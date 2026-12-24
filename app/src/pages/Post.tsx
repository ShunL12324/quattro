// Post page (Step 3): pieces of work as folded lines and open plates interleaved with ordinary
// comment trees in id order, questions & one-click answering (`Ask`), splitting off any comment
// into a new post (`另开一帖`), related `PostLink`s, `#12` links, post menu (stop / resume / join),
// fresh marks on new comments & folded pieces, attachments, and `#c<id>` jump/highlight.
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import type { Found, Id, Member, Ms, Post as PostRowType, Session, Work as WorkRowType } from "@quattro/contract";
import {
  Ask,
  Button,
  Change,
  Empty,
  Hit,
  Menu,
  MenuItem,
  Notice,
  Page,
  Person,
  PostHead,
  PostLayout,
  PostLink,
  Said,
  Search,
  SideSection,
  Step,
  Tree,
  Work,
} from "@quattro/kit";
import {
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  bossFace,
  type ChangesTarget,
  type CommentIndex,
  leavePost,
  memberFace,
  moveWhyNot,
  openImage,
  openPost,
  type PendingComment,
  postDraftKey,
  replyDraftKey,
  type Text,
  useActions,
  useChildCommentIds,
  useComment,
  useCoreTarget,
  useJoinedIntoPost,
  useJumpSeq,
  useMember,
  useNow,
  useOpenedSeenAt,
  useOpenWorks,
  usePendingComments,
  usePost,
  usePostByNumber,
  usePostCommentIndex,
  usePostSessionIds,
  usePostSessions,
  usePostWorkIds,
  usePostWorks,
  useProject,
  useProjectMembers,
  useProjectPostGroups,
  useProjectPostTitles,
  useQuestion,
  useSession,
  useSplitFromComment,
  useSplitFromPost,
  useText,
  useWatchPost,
  useWork,
  whyNot,
} from "../hooks.tsx";
import { AwayPanel, HEAD_ID, jumpTo, STOPPED_ID, UsageSection } from "./AwayPanel.tsx";
import { PostChangesModal } from "./ChangesModal.tsx";
import { Composer } from "./Composer.tsx";
import {
  hasBranchChange,
  isCommentFresh,
  personDoing,
  postHeadTitle,
  postMemberLight,
  postTone,
  retryWhy,
  stoppedWhy,
  summarizePostChanges,
  workHasFresh,
  workLine,
  workOwnerLight,
} from "./format.ts";
import { Markdown } from "./Markdown.tsx";
import {
  buildPostSegments,
  collectOrdinaryIds,
  collectSubtreeIds,
  computeInitialOpenWorks,
  expandHidden,
  initialOpenSet,
  mergeOpenSet,
  rootOf,
} from "./tree.ts";

const LIT_DURATION_MS = 1800;
/** How long until the core is asked again what a moderator at work has changed. */
const DIRECT_FILES_MS = 5000;
const EMPTY_ID_SET: ReadonlySet<Id> = new Set();

type WorkMeta = Pick<WorkRowType, "id" | "title" | "state">;
type CommentWriterTarget = { id: Id; mode: "reply" | "split" };

interface MarkdownEnv {
  projectId: Id;
  postTitles: ReadonlyMap<number, string>;
  onOpenPost: (n: number) => void;
  fileUrl: (id: Id) => string;
  onOpenImage: (src: string, alt: string) => void;
  onOpenFile: (id: Id, name: string) => void;
}

/**
 * How many files the moderator of a post without pieces changed, committed or not; `null`: not known. No row tells
 * of files that are not committed, so the core is asked: again and again while someone is at work, else once.
 */
function useDirectFiles(postId: Id, enabled: boolean, working: boolean): number | null {
  const actions = useActions();
  const coreTarget = useCoreTarget();
  const [known, setKnown] = useState<{ postId: Id; files: number } | null>(null);

  useEffect(() => {
    if (!enabled || !coreTarget) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (first: boolean) => {
      if (first || document.visibilityState === "visible") {
        try {
          const { total } = await actions.getChanges({ post: postId }, controller.signal);
          if (controller.signal.aborted) return;
          setKnown((was) => (was?.postId === postId && was.files === total ? was : { postId, files: total }));
        } catch {
          // What was known stays; the window itself says why when it cannot be read.
        }
      }
      if (working && !controller.signal.aborted) timer = setTimeout(() => void ask(false), DIRECT_FILES_MS);
    };
    void ask(true);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [actions, coreTarget, enabled, postId, working]);

  return enabled && known?.postId === postId ? known.files : null;
}

/** Sidebar "Changes" summary: covers work branches and what the moderator changes directly, committed or not. */
function SidebarChanges({
  postId,
  direct,
  onOpen,
  t,
}: {
  postId: Id;
  /** Open and without pieces: its moderator may have changes that are not committed. */
  direct: boolean;
  onOpen: () => void;
  t: Text;
}) {
  const works = usePostWorks(postId);
  const sessions = usePostSessions(postId);
  const working = sessions.some((s) => s.state === "working");
  const directFiles = useDirectFiles(postId, direct, working);
  const summary = useMemo(() => summarizePostChanges(works, sessions), [works, sessions]);

  const filesCount = direct && directFiles !== null && directFiles > 0 ? directFiles : summary?.files;
  if (!summary && filesCount === undefined) return null;
  return (
    <SideSection title={t.post.changes}>
      <Change
        files={filesCount !== undefined ? t.work.files(filesCount) : t.changes.openPost}
        added={summary?.added}
        removed={summary?.removed}
        label={filesCount !== undefined ? t.changes.openPost : undefined}
        onOpen={onOpen}
      />
    </SideSection>
  );
}

/** Registers `session.member -> session.id` so the 1-2 working comments & pieces read live session state per row. */
function SessionIndexEntry({
  sessionId,
  onReport,
}: {
  sessionId: Id;
  onReport: (memberId: Id, sessionId: Id) => void;
}) {
  const session = useSession(sessionId);
  useLayoutEffect(() => {
    if (session) onReport(session.member, session.id);
  }, [session, onReport]);
  return null;
}

/** Tracks per-work `{ id, title, state }` without waking `PostContent` when only `last` or branch stats change. */
function WorkIndexEntry({ workId, onReport }: { workId: Id; onReport: (meta: WorkMeta) => void }) {
  const work = useWork(workId);
  useLayoutEffect(() => {
    if (work) onReport({ id: work.id, title: work.title, state: work.state });
  }, [work, onReport]);
  return null;
}

const RelatedPostLink = memo(function RelatedPostLink({
  projectId,
  postId,
  commentId,
  why,
  t,
}: {
  projectId: Id;
  postId: Id;
  commentId?: Id | null;
  why?: string;
  t: Text;
}) {
  const target = usePost(postId);
  const handleOpen = useCallback(() => {
    if (target) openPost(projectId, target.n, commentId ?? null);
  }, [commentId, projectId, target]);

  if (!target) return null;
  return (
    <PostLink
      n={target.n}
      title={target.title}
      why={why}
      tone={postTone(target.state)}
      state={target.joined !== null ? t.post.joined : t.post.state[target.state]}
      onOpen={handleOpen}
    />
  );
});

/** Without the project's folder a word from the boss does not make anyone go on. */
function personLabels(t: Text, projectMissing: boolean) {
  return { ...t.post, stop: t.stop, ...(projectMissing && { halted: t.folder.missing }) };
}

const SidebarPerson = memo(function SidebarPerson({
  post,
  memberId,
  sessionId,
  t,
}: {
  post: PostRowType;
  memberId: Id;
  sessionId: Id | null;
  t: Text;
}) {
  const member = useMember(memberId);
  const session = useSession(sessionId ?? -1);
  const nowLine = useNow(sessionId);
  const activeSession = sessionId !== null ? session : undefined;
  const activeWork = useWork(activeSession?.work ?? -1);
  const light = postMemberLight(post, activeSession, memberId);
  const tag = memberId === post.moderator ? t.moderator : undefined;
  const projectMissing = useProject(post.project)?.missing ?? false;
  const doing = personDoing(post, activeSession, nowLine, personLabels(t, projectMissing));
  const work = activeSession?.work != null ? activeWork?.title : undefined;
  return (
    <Person
      face={memberFace(member, light)}
      tag={tag}
      work={work}
      doing={doing}
      more={<OwnWords post={post} session={activeSession} t={t} />}
    />
  );
});

const SidebarSessionPerson = memo(function SidebarSessionPerson({
  post,
  sessionId,
  t,
}: {
  post: PostRowType;
  sessionId: Id;
  t: Text;
}) {
  const session = useSession(sessionId);
  const member = useMember(session?.member ?? null);
  const nowLine = useNow(sessionId);
  const projectMissing = useProject(post.project)?.missing ?? false;
  const activeWork = useWork(session?.work ?? -1);
  if (!session || session.member === post.moderator) return null;
  const light = postMemberLight(post, session, session.member);
  const doing = personDoing(post, session, nowLine, personLabels(t, projectMissing));
  const work = session.work !== null ? activeWork?.title : undefined;
  return (
    <Person
      face={memberFace(member, light)}
      work={work}
      doing={doing}
      more={<OwnWords post={post} session={session} t={t} />}
    />
  );
});

const SidebarStep = memo(function SidebarStep({
  projectId,
  postN,
  workId,
  t,
}: {
  projectId: Id;
  postN: number;
  workId: Id;
  t: Text;
}) {
  const work = useWork(workId);
  const handleOpen = useCallback(() => {
    openPost(projectId, postN, workId);
  }, [postN, projectId, workId]);

  if (!work) return null;
  const label = work.stopped ? t.work.stopped : work.dropped ? t.work.dropped : t.work.stage[work.state];
  return <Step title={work.title} stage={work.state} label={label} onOpen={handleOpen} />;
});

const JoinCandidateHit = memo(function JoinCandidateHit({
  postId,
  text,
  currentPostId,
  t,
  onPick,
}: {
  postId: Id;
  text?: string;
  currentPostId: Id;
  t: Text;
  onPick: (targetId: Id) => void;
}) {
  const target = usePost(postId);
  const newer = usePost(target?.newer ?? null);
  const handlePick = useCallback(() => {
    if (target) onPick(target.id);
  }, [onPick, target]);

  if (!target || target.id === currentPostId || target.joined !== null) return null;
  const line = text ?? target.result ?? target.last?.text ?? "";
  return (
    <Hit
      n={target.n}
      title={target.title}
      text={line}
      time={t.formatTime(target.active_at)}
      state={target.result !== null && newer ? t.post.newer(newer.n) : t.post.state[target.state]}
      tone={postTone(target.state)}
      onOpen={handlePick}
    />
  );
});

/** What failed in the engine's own words, under a member it is not already told of above the writer. */
function OwnWords({ post, session, t }: { post: PostRowType; session: Session | undefined; t: Text }) {
  const [open, setOpen] = useState(false);
  if (session?.state !== "failed" || !session.error || session.error === post.error) return null;
  return (
    <>
      <Button onClick={() => setOpen(!open)}>{open ? t.stop.ownClose : t.stop.own}</Button>
      {open && <span>{session.error}</span>}
    </>
  );
}

/** Above the writer of a stopped post: why, and how it goes on. */
function Stopped({ post, projectMissing, t }: { post: PostRowType; projectMissing: boolean; t: Text }) {
  const actions = useActions();
  const [failed, setFailed] = useState<{ missing: boolean; message: string } | null>(null);
  const [moving, setMoving] = useState(false);
  const [own, setOwn] = useState(false);
  const { line, quota } = stoppedWhy(post.error, t.stop, projectMissing);
  const said = projectMissing ? null : post.error;
  const activeFailed = failed?.missing === projectMissing ? failed.message : null;

  const handleResume = useCallback(() => {
    setFailed(null);
    void actions.resume(post.id).catch((err) => setFailed({ missing: false, message: whyNot(err, t) }));
  }, [actions, post.id, t]);

  const handleChooseFolder = useCallback(async () => {
    if (moving) return;
    setMoving(true);
    try {
      const folder = await actions.pickFolder();
      if (!folder) return;
      setFailed(null);
      try {
        await actions.moveProject(post.project, folder);
      } catch (err) {
        setFailed({ missing: true, message: moveWhyNot(err, t) });
      }
    } finally {
      setMoving(false);
    }
  }, [actions, moving, post.project, t]);

  return (
    <>
      <p role="status" id={STOPPED_ID}>
        {line}
        {quota && ` · ${t.stop.later}`}{" "}
        {projectMissing ? (
          <Button disabled={moving} onClick={() => void handleChooseFolder()}>
            {t.folder.choose}
          </Button>
        ) : (
          <Button onClick={handleResume}>{t.post.resume}</Button>
        )}
        {said !== null && <Button onClick={() => setOwn(!own)}>{own ? t.stop.ownClose : t.stop.own}</Button>}
      </p>
      {said !== null && own && (
        <p role="status" data-tone="calm">
          {said}
        </p>
      )}
      {activeFailed && <p role="alert">{activeFailed}</p>}
    </>
  );
}

/** Above the writer of a `doing` post waiting to try again by itself: when, and a button to try now. */
function Retrying({ post, t }: { post: PostRowType; t: Text }) {
  const actions = useActions();
  const [failed, setFailed] = useState<string | null>(null);
  const handleTryNow = useCallback(() => {
    setFailed(null);
    void actions.resume(post.id).catch((err) => setFailed(whyNot(err, t)));
  }, [actions, post.id, t]);

  if (post.retry_at === null) return null;
  const { line } = retryWhy(post.error, post.retry_at, t.retry);

  return (
    <>
      <p role="status" data-tone="calm">
        {line} <Button onClick={handleTryNow}>{t.retry.now}</Button>
      </p>
      {failed && <p role="alert">{failed}</p>}
    </>
  );
}

/** Below the head of a solved post that still leaves a step for the boss: what is left, and a way to tick it off. */
function PostTodo({ post, t }: { post: PostRowType; t: Text }) {
  const actions = useActions();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const handleTick = useCallback(() => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    void actions.ticked(post.id).catch((err) => {
      setBusy(false);
      setFailed(whyNot(err, t));
    });
  }, [actions, busy, post.id, t]);

  if (post.state !== "done" || !post.todo) return null;

  return (
    <>
      <p role="status">
        {t.post.todo(post.todo)}{" "}
        <Button disabled={busy} onClick={handleTick}>
          {t.post.tickTodo}
        </Button>
      </p>
      {failed && <p role="alert">{failed}</p>}
    </>
  );
}

/** Above the writer of a post whose work is ready: which post it waits for, and a button that opens that one. */
function WaitingFor({ projectId, postId, t }: { projectId: Id; postId: Id; t: Text }) {
  const target = usePost(postId);
  if (!target) return null;
  return (
    <p role="status" data-tone="calm">
      {t.waits.line(target.n)} <Button onClick={() => openPost(projectId, target.n)}>{t.waits.open(target.n)}</Button>
    </p>
  );
}

/** Post actions menu in the top bar: stop or resume, and join into another post via inline search. */
function PostMenu({
  projectId,
  projectMissing,
  post,
  t,
  onActionError,
}: {
  projectId: Id;
  projectMissing: boolean;
  post: PostRowType;
  t: Text;
  onActionError: (why: string | null) => void;
}) {
  const actions = useActions();
  const groups = useProjectPostGroups(projectId);
  const [joinOpen, setJoinOpen] = useState(false);
  const [joinQuery, setJoinQuery] = useState("");
  const [joinResult, setJoinResult] = useState<{ query: string; hits: Found[]; near: boolean } | null>(null);

  const trimmed = joinQuery.trim();

  useEffect(() => {
    if (!joinOpen || !trimmed) return;
    const controller = new AbortController();
    void actions
      .find(projectId, trimmed, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setJoinResult({ query: trimmed, hits: res.hits, near: res.near });
      })
      .catch(() => {
        if (!controller.signal.aborted) setJoinResult({ query: trimmed, hits: [], near: false });
      });
    return () => controller.abort();
  }, [actions, joinOpen, projectId, trimmed]);

  const handleClose = useCallback(() => {
    setJoinOpen(false);
    setJoinQuery("");
    setJoinResult(null);
  }, []);

  const handleStop = useCallback(() => {
    onActionError(null);
    void actions.stop(post.id).catch((err) => {
      onActionError(whyNot(err, t));
    });
  }, [actions, onActionError, post.id, t]);

  const handleResume = useCallback(() => {
    onActionError(null);
    void actions.resume(post.id).catch((err) => {
      onActionError(whyNot(err, t));
    });
  }, [actions, onActionError, post.id, t]);

  const handleJoin = useCallback(
    (intoId: Id) => {
      onActionError(null);
      void actions.join(post.id, intoId).catch((err) => {
        onActionError(whyNot(err, t));
      });
    },
    [actions, onActionError, post.id, t],
  );

  const canStop = post.state === "doing" || post.working.length > 0;
  const canResume = post.state === "halted" && !projectMissing;
  const canJoin = post.joined === null;

  const uniqueHits = useMemo(() => {
    if (!trimmed || joinResult?.query !== trimmed) return [];
    const seen = new Set<Id>();
    const list: Found[] = [];
    for (const h of joinResult.hits) {
      if (h.post === post.id || seen.has(h.post)) continue;
      seen.add(h.post);
      list.push(h);
    }
    return list;
  }, [joinResult, post.id, trimmed]);

  const fallbackCandidates = useMemo(() => {
    if (!joinOpen || trimmed) return [];
    return [...groups.asking, ...groups.doing, ...groups.done].filter((id) => id !== post.id).slice(0, 8);
  }, [groups, joinOpen, post.id, trimmed]);

  if (!canStop && !canResume && !canJoin) return null;

  return (
    <Menu label={t.post.more} onClose={handleClose}>
      {canStop && <MenuItem onClick={handleStop}>{t.post.stop}</MenuItem>}
      {canResume && <MenuItem onClick={handleResume}>{t.post.resume}</MenuItem>}
      {canJoin && (
        <MenuItem keepOpen onClick={() => setJoinOpen(true)}>
          {t.post.join}
        </MenuItem>
      )}
      {joinOpen && (
        <>
          <Search value={joinQuery} placeholder={t.post.joinPlaceholder} onChange={setJoinQuery} />
          {trimmed ? (
            joinResult?.query === trimmed && uniqueHits.length === 0 ? (
              <Empty>{t.home.noHits}</Empty>
            ) : (
              <>
                {joinResult?.query === trimmed && joinResult.near && <Notice>{t.home.searchNear}</Notice>}
                {uniqueHits.map((h) => (
                  <JoinCandidateHit
                    key={h.post}
                    postId={h.post}
                    text={h.text}
                    currentPostId={post.id}
                    t={t}
                    onPick={handleJoin}
                  />
                ))}
              </>
            )
          ) : (
            fallbackCandidates.map((id) => (
              <JoinCandidateHit key={id} postId={id} currentPostId={post.id} t={t} onPick={handleJoin} />
            ))
          )}
        </>
      )}
    </Menu>
  );
}

function PendingSaid({
  pending,
  memberNames,
  mdEnv,
  t,
  onRetry,
}: {
  pending: PendingComment;
  memberNames: ReadonlySet<string>;
  mdEnv: MarkdownEnv;
  t: Text;
  onRetry: (key: string) => void;
}) {
  return (
    <Said
      id={`pending-${pending.key}`}
      face={bossFace(t)}
      time={t.formatDateTime(pending.created_at)}
      pending={!pending.error}
      failed={
        pending.error
          ? {
              why: t.refusal[pending.error.code],
              retryLabel: t.post.retry,
              onRetry: () => onRetry(pending.key),
            }
          : undefined
      }
    >
      <Markdown body={pending.body} members={memberNames} youLabel={t.boss} {...mdEnv} />
    </Said>
  );
}

const SessionByMemberContext = createContext<ReadonlyMap<Id, Id>>(new Map());

/** Subscribes to `useNow` ONLY for a working member's single latest comment in this post. */
function WorkingLatestSaid({
  memberId,
  id,
  face,
  tag,
  time,
  lit,
  fresh,
  reply,
  split,
  extra,
  replies,
  fallbackNow,
  children,
}: {
  memberId: Id;
  id: string;
  face: ReturnType<typeof memberFace>;
  tag?: string;
  time: string;
  lit: boolean;
  fresh?: boolean;
  reply?: { label: string; onClick: () => void };
  split?: { label: string; onClick: () => void };
  extra?: ReactNode;
  replies?: ReactNode;
  fallbackNow: string;
  children: ReactNode;
}) {
  const sessionByMember = useContext(SessionByMemberContext);
  const sessionId = sessionByMember.get(memberId) ?? null;
  const nowLine = useNow(sessionId);
  return (
    <Said
      id={id}
      face={face}
      tag={tag}
      time={time}
      now={nowLine?.trim() || fallbackNow}
      lit={lit}
      fresh={fresh}
      reply={reply}
      split={split}
      extra={extra}
      replies={replies}
    >
      {children}
    </Said>
  );
}

interface CommentNodeProps {
  projectId: Id;
  post: PostRowType;
  commentId: Id;
  /** True for the root comment of an open `Work` (the piece already has its own reply writer below the tree). */
  isWorkRoot?: boolean;
  memberNames: ReadonlySet<string>;
  mdEnv: MarkdownEnv;
  workingSet: ReadonlySet<Id>;
  latestByAuthor: ReadonlyMap<Id, Id>;
  pendingByParent: ReadonlyMap<Id | null, readonly PendingComment[]>;
  openSet: ReadonlySet<Id>;
  openedSeenAt: Ms | null | undefined;
  litId: Id | null;
  commentWriter: CommentWriterTarget | null;
  onExpandHidden: (hiddenIds: readonly Id[]) => void;
  onToggleWriter: (id: Id, mode: "reply" | "split") => void;
  onCloseWriter: () => void;
  onRetry: (key: string) => void;
  t: Text;
}

const CommentNode = memo(function CommentNode({
  projectId,
  post,
  commentId,
  isWorkRoot,
  memberNames,
  mdEnv,
  workingSet,
  latestByAuthor,
  pendingByParent,
  openSet,
  openedSeenAt,
  litId,
  commentWriter,
  onExpandHidden,
  onToggleWriter,
  onCloseWriter,
  onRetry,
  t,
}: CommentNodeProps) {
  const actions = useActions();
  const comment = useComment(commentId);
  const author = useMember(comment?.author ?? null);
  const childIds = useChildCommentIds(post.id, commentId);
  const question = useQuestion(commentId);
  const splitPostIds = useSplitFromComment(commentId);
  const [pickError, setPickError] = useState<string | null>(null);

  const handleReplyClick = useCallback(() => {
    onToggleWriter(commentId, "reply");
  }, [commentId, onToggleWriter]);

  const handleSplitClick = useCallback(() => {
    onToggleWriter(commentId, "split");
  }, [commentId, onToggleWriter]);

  const handlePickOption = useCallback(
    (at: number) => {
      if (!question) return;
      setPickError(null);
      void actions.answer(question.id, at, null).catch((err) => {
        setPickError(whyNot(err, t));
      });
    },
    [actions, question, t],
  );

  const handleReplySubmit = useCallback(
    (body: string) => actions.say(post.id, commentId, body),
    [actions, commentId, post.id],
  );

  const handleSplitSubmit = useCallback(
    (body: string) => actions.split(projectId, body, { post: post.id, comment: commentId }),
    [actions, commentId, post.id, projectId],
  );

  const handleAnswerTextSubmit = useCallback(
    (body: string) => (question ? actions.answer(question.id, null, body) : Promise.resolve()),
    [actions, question],
  );

  if (!comment) return null;

  const isOpenQuestion = question?.state === "open";
  const isWorking = comment.author !== null && workingSet.has(comment.author);
  const light = isOpenQuestion
    ? "ask"
    : comment.author === null
      ? "done"
      : isWorking
        ? "work"
        : post.state === "done" && comment.author === post.moderator
          ? "done"
          : "rest";
  const face = comment.author === null ? bossFace(t) : memberFace(author, light);
  const tag = comment.author !== null && comment.author === post.moderator ? t.moderator : undefined;
  const isWorkingLatest = isWorking && comment.author !== null && latestByAuthor.get(comment.author) === comment.id;
  const fresh = openedSeenAt !== undefined && isCommentFresh(comment, openedSeenAt);

  const pendingHere = pendingByParent.get(commentId) ?? [];
  const isReplyingHere = !isWorkRoot && commentWriter?.id === commentId && commentWriter.mode === "reply";
  const isSplittingHere = commentWriter?.id === commentId && commentWriter.mode === "split";

  const shownChildIds: Id[] = [];
  const hiddenChildIds: Id[] = [];
  for (const cid of childIds) {
    if (openSet.has(cid)) shownChildIds.push(cid);
    else hiddenChildIds.push(cid);
  }

  const hasReplies =
    hiddenChildIds.length > 0 ||
    shownChildIds.length > 0 ||
    pendingHere.length > 0 ||
    isReplyingHere ||
    isSplittingHere;
  let repliesNode: ReactNode = undefined;
  if (hasReplies) {
    repliesNode = (
      <>
        {hiddenChildIds.length > 0 && (
          <li>
            <Button onClick={() => onExpandHidden(hiddenChildIds)}>{t.post.moreReplies(hiddenChildIds.length)}</Button>
          </li>
        )}
        {shownChildIds.map((cid) => (
          <CommentNode
            key={cid}
            projectId={projectId}
            post={post}
            commentId={cid}
            memberNames={memberNames}
            mdEnv={mdEnv}
            workingSet={workingSet}
            latestByAuthor={latestByAuthor}
            pendingByParent={pendingByParent}
            openSet={openSet}
            openedSeenAt={openedSeenAt}
            litId={litId}
            commentWriter={commentWriter}
            onExpandHidden={onExpandHidden}
            onToggleWriter={onToggleWriter}
            onCloseWriter={onCloseWriter}
            onRetry={onRetry}
            t={t}
          />
        ))}
        {pendingHere.map((p) => (
          <PendingSaid key={p.key} pending={p} memberNames={memberNames} mdEnv={mdEnv} t={t} onRetry={onRetry} />
        ))}
        {isReplyingHere && (
          <li>
            <Composer
              kind="reply"
              draftKey={replyDraftKey(post.id, commentId)}
              placeholder={t.post.replyPlaceholder}
              sendLabel={t.post.send}
              autoFocus
              optimistic
              onSubmit={handleReplySubmit}
              onSubmitted={onCloseWriter}
              onEscape={onCloseWriter}
              t={t}
            />
          </li>
        )}
        {isSplittingHere && (
          <li>
            <Composer
              kind="reply"
              draftKey={null}
              placeholder={t.post.splitPlaceholder}
              sendLabel={t.post.split}
              autoFocus
              allowEmpty
              onSubmit={handleSplitSubmit}
              onSubmitted={onCloseWriter}
              onEscape={onCloseWriter}
              t={t}
            />
          </li>
        )}
      </>
    );
  }

  const showAsk = isOpenQuestion || (question?.state === "answered" && question.picked !== null);
  let extraNode: ReactNode = undefined;
  if (showAsk || pickError || splitPostIds.length > 0) {
    extraNode = (
      <>
        {showAsk && question && (
          <Ask
            options={question.options}
            best={question.best !== null ? { at: question.best, label: t.post.best } : undefined}
            picked={question.picked !== null ? { at: question.picked, label: t.post.picked } : undefined}
            closed={!isOpenQuestion}
            writer={
              isOpenQuestion ? (
                <Composer
                  kind="reply"
                  draftKey={replyDraftKey(post.id, question.id)}
                  placeholder={t.post.answerPlaceholder}
                  sendLabel={t.post.answerSend}
                  onSubmit={handleAnswerTextSubmit}
                  t={t}
                />
              ) : undefined
            }
            onPick={handlePickOption}
          />
        )}
        {pickError && <p role="alert">{pickError}</p>}
        {splitPostIds.map((spId) => (
          <RelatedPostLink key={spId} projectId={projectId} postId={spId} why={t.post.splitWhy} t={t} />
        ))}
      </>
    );
  }

  const reply = isWorkRoot ? undefined : { label: t.post.reply, onClick: handleReplyClick };
  const split = { label: t.post.split, onClick: handleSplitClick };
  const body = <Markdown body={comment.body} members={memberNames} youLabel={t.boss} {...mdEnv} />;

  if (isWorkingLatest && comment.author !== null) {
    return (
      <WorkingLatestSaid
        memberId={comment.author}
        id={`c${comment.id}`}
        face={face}
        tag={tag}
        time={t.formatDateTime(comment.created_at)}
        lit={litId === comment.id}
        fresh={fresh}
        reply={reply}
        split={split}
        extra={extraNode}
        replies={repliesNode}
        fallbackNow={t.post.working}
      >
        {body}
      </WorkingLatestSaid>
    );
  }

  return (
    <Said
      id={`c${comment.id}`}
      face={face}
      tag={tag}
      time={t.formatDateTime(comment.created_at)}
      lit={litId === comment.id}
      fresh={fresh}
      reply={reply}
      split={split}
      extra={extraNode}
      replies={repliesNode}
    >
      {body}
    </Said>
  );
});

/**
 * Mounted ONLY when a piece of work is open. Maintains its own monotonic open set scoped strictly
 * to this piece's subtree so folded pieces never count in the open set.
 */
function WorkBody({
  projectId,
  post,
  workId,
  stopped,
  onResume,
  index,
  memberNames,
  mdEnv,
  workingSet,
  pendingByParent,
  openedSeenAt,
  focusId,
  litId,
  commentWriter,
  onToggleWriter,
  onCloseWriter,
  onRetry,
  t,
}: {
  projectId: Id;
  post: PostRowType;
  workId: Id;
  stopped: boolean;
  onResume: () => void;
  index: CommentIndex;
  memberNames: ReadonlySet<string>;
  mdEnv: MarkdownEnv;
  workingSet: ReadonlySet<Id>;
  pendingByParent: ReadonlyMap<Id | null, readonly PendingComment[]>;
  openedSeenAt: Ms | null | undefined;
  focusId: Id | null;
  litId: Id | null;
  commentWriter: CommentWriterTarget | null;
  onToggleWriter: (id: Id, mode: "reply" | "split") => void;
  onCloseWriter: () => void;
  onRetry: (key: string) => void;
  t: Text;
}) {
  const actions = useActions();
  const subtreeIds = useMemo(() => collectSubtreeIds(workId, index.childrenByParent), [workId, index.childrenByParent]);

  const pinnedIds = useMemo(() => {
    const list: Id[] = [workId];
    if (commentWriter !== null && rootOf(commentWriter.id, index.parentOf) === workId) list.push(commentWriter.id);
    for (const parent of pendingByParent.keys()) {
      if (parent !== null && rootOf(parent, index.parentOf) === workId) list.push(parent);
    }
    return list;
  }, [commentWriter, index.parentOf, pendingByParent, workId]);

  const [openState, setOpenState] = useState<{ open: ReadonlySet<Id>; maxId: Id }>(() => ({
    open: mergeOpenSet(initialOpenSet(subtreeIds, index.parentOf), {
      ids: subtreeIds,
      prevMaxId: subtreeIds.at(-1) ?? 0,
      parentOf: index.parentOf,
      focusId,
      pinnedIds,
    }),
    maxId: subtreeIds.at(-1) ?? 0,
  }));

  const openSet = mergeOpenSet(openState.open, {
    ids: subtreeIds,
    prevMaxId: openState.maxId,
    parentOf: index.parentOf,
    focusId,
    pinnedIds,
  });
  const currentMaxId = subtreeIds.at(-1) ?? 0;
  if (openSet !== openState.open || currentMaxId > openState.maxId) {
    setOpenState({ open: openSet, maxId: Math.max(openState.maxId, currentMaxId) });
  }

  const handleExpandHidden = useCallback(
    (hiddenIds: readonly Id[]) => {
      setOpenState((prev) => ({
        ...prev,
        open: expandHidden(prev.open, hiddenIds, index.childrenByParent),
      }));
    },
    [index.childrenByParent],
  );

  const handleWorkReplySubmit = useCallback(
    (body: string) => actions.say(post.id, workId, body),
    [actions, post.id, workId],
  );

  return (
    <>
      <Tree>
        <CommentNode
          projectId={projectId}
          post={post}
          commentId={workId}
          isWorkRoot
          memberNames={memberNames}
          mdEnv={mdEnv}
          workingSet={workingSet}
          latestByAuthor={index.latestByAuthor}
          pendingByParent={pendingByParent}
          openSet={openSet}
          openedSeenAt={openedSeenAt}
          litId={litId}
          commentWriter={commentWriter}
          onExpandHidden={handleExpandHidden}
          onToggleWriter={onToggleWriter}
          onCloseWriter={onCloseWriter}
          onRetry={onRetry}
          t={t}
        />
      </Tree>
      {stopped && (
        <p role="status">
          {t.work.stoppedNote} <Button onClick={onResume}>{t.post.resume}</Button>
        </p>
      )}
      <Composer
        kind="reply"
        draftKey={replyDraftKey(post.id, workId)}
        placeholder={t.work.replyPlaceholder}
        sendLabel={t.post.reply}
        optimistic
        onSubmit={handleWorkReplySubmit}
        t={t}
      />
    </>
  );
}

const WorkItem = memo(function WorkItem({
  projectId,
  post,
  workId,
  open,
  workMetaById,
  memberById,
  index,
  memberNames,
  mdEnv,
  workingSet,
  pendingByParent,
  openedSeenAt,
  focusId,
  litId,
  commentWriter,
  onToggle,
  onOpenChanges,
  onToggleWriter,
  onCloseWriter,
  onRetry,
  t,
}: {
  projectId: Id;
  post: PostRowType;
  workId: Id;
  open: boolean;
  workMetaById: ReadonlyMap<Id, WorkMeta>;
  memberById: ReadonlyMap<Id, Member>;
  index: CommentIndex;
  memberNames: ReadonlySet<string>;
  mdEnv: MarkdownEnv;
  workingSet: ReadonlySet<Id>;
  pendingByParent: ReadonlyMap<Id | null, readonly PendingComment[]>;
  openedSeenAt: Ms | null | undefined;
  focusId: Id | null;
  litId: Id | null;
  commentWriter: CommentWriterTarget | null;
  onToggle: (workId: Id) => void;
  onOpenChanges: (workId: Id) => void;
  onToggleWriter: (id: Id, mode: "reply" | "split") => void;
  onCloseWriter: () => void;
  onRetry: (key: string) => void;
  t: Text;
}) {
  const actions = useActions();
  const work = useWork(workId);
  const owner = useMember(work?.owner ?? null);
  const sessionByMember = useContext(SessionByMemberContext);
  const ownerSessionId = work ? (sessionByMember.get(work.owner) ?? null) : null;
  const ownerSession = useSession(ownerSessionId ?? -1);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleToggle = useCallback(() => {
    onToggle(workId);
  }, [onToggle, workId]);

  const handleOpenChanges = useCallback(() => {
    onOpenChanges(workId);
  }, [onOpenChanges, workId]);

  const handleStop = useCallback(() => {
    setActionError(null);
    void actions.stop(post.id, workId).catch((err) => setActionError(whyNot(err, t)));
  }, [actions, post.id, t, workId]);

  const handleResume = useCallback(() => {
    setActionError(null);
    void actions.resume(post.id, workId).catch((err) => setActionError(whyNot(err, t)));
  }, [actions, post.id, t, workId]);

  if (!work) return null;

  const activeOwnerSession = ownerSessionId !== null ? ownerSession : undefined;
  const face = memberFace(owner, workOwnerLight(work, activeOwnerSession));
  const helperNames = work.helpers.map((id) => memberById.get(id)?.name ?? "?");
  const who = t.work.who(owner?.name ?? "?", helperNames, work.state === "done");
  const stageLabel = work.stopped ? t.work.stopped : work.dropped ? t.work.dropped : t.work.stage[work.state];
  // (open asking has the question right below; stageLabel already says so)
  const line = open && work.state === "asking" ? undefined : workLine(work, workMetaById, t.work.waitingFor, t.boss);
  const change = hasBranchChange(work.branch) ? (
    <Change
      files={t.work.files(work.branch.files)}
      added={work.branch.added}
      removed={work.branch.removed}
      label={t.changes.openWork(work.title)}
      onOpen={handleOpenChanges}
    />
  ) : undefined;
  const fresh =
    !open && openedSeenAt !== undefined && workHasFresh(index.latestMemberAtByRoot.get(work.id), openedSeenAt);
  const action =
    work.state === "done"
      ? undefined
      : work.stopped
        ? { label: t.post.resume, onClick: handleResume }
        : { label: t.post.stop, onClick: handleStop };

  return (
    <Work
      face={face}
      title={work.title}
      who={who}
      line={line}
      stage={work.state}
      stageLabel={stageLabel}
      fresh={fresh}
      stopped={work.stopped}
      action={action}
      error={actionError ?? undefined}
      change={change}
      open={open}
      onToggle={handleToggle}
    >
      {open && (
        <WorkBody
          projectId={projectId}
          post={post}
          workId={work.id}
          stopped={work.stopped}
          onResume={handleResume}
          index={index}
          memberNames={memberNames}
          mdEnv={mdEnv}
          workingSet={workingSet}
          pendingByParent={pendingByParent}
          openedSeenAt={openedSeenAt}
          focusId={focusId}
          litId={litId}
          commentWriter={commentWriter}
          onToggleWriter={onToggleWriter}
          onCloseWriter={onCloseWriter}
          onRetry={onRetry}
          t={t}
        />
      )}
    </Work>
  );
});

function PostContent({
  projectId,
  post,
  commentId,
  t,
}: {
  projectId: Id;
  post: PostRowType;
  commentId: Id | null;
  t: Text;
}) {
  const postId = post.id;
  const project = useProject(projectId);
  const projectMissing = project?.missing ?? false;
  const members = useProjectMembers(projectId);
  const postTitles = useProjectPostTitles(projectId);
  const index = usePostCommentIndex(postId);
  const rootIds = useChildCommentIds(postId, null);
  const workIds = usePostWorkIds(postId);
  const pendingComments = usePendingComments(postId);
  const sessionIds = usePostSessionIds(postId);
  const splitFromPostIds = useSplitFromPost(postId);
  const joinedIntoPostIds = useJoinedIntoPost(postId);
  const openedSeenAt = useOpenedSeenAt(postId);
  const coreTarget = useCoreTarget();
  const actions = useActions();
  const jumpSeq = useJumpSeq();
  const [storedOpenWorks, setStoredOpenWorks] = useOpenWorks(postId);

  const [commentWriter, setCommentWriter] = useState<CommentWriterTarget | null>(null);
  const [litId, setLitId] = useState<Id | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [openChanges, setOpenChanges] = useState<ChangesTarget | null>(null);
  const [sessionByMember, setSessionByMember] = useState<ReadonlyMap<Id, Id>>(() => new Map());
  const [workMetaById, setWorkMetaById] = useState<ReadonlyMap<Id, WorkMeta>>(() => new Map());

  const workIdSet = useMemo(() => new Set(workIds), [workIds]);

  const memberById = useMemo(() => {
    const map = new Map<Id, Member>();
    for (const m of members) map.set(m.id, m);
    return map;
  }, [members]);

  const pendingByParent = useMemo(() => {
    const map = new Map<Id | null, PendingComment[]>();
    for (const p of pendingComments) {
      let list = map.get(p.parent);
      if (!list) map.set(p.parent, (list = []));
      list.push(p);
    }
    return map;
  }, [pendingComments]);

  const mdEnv = useMemo<MarkdownEnv>(
    () => ({
      projectId,
      postTitles,
      onOpenPost: (n) => openPost(projectId, n),
      fileUrl: (id) =>
        coreTarget
          ? `${coreTarget.url.replace(/\/+$/, "")}/file/${id}?token=${encodeURIComponent(coreTarget.token)}`
          : `quattro:file/${id}`,
      onOpenImage: openImage,
      onOpenFile: (id, name) => void actions.openFile(id, name),
    }),
    [actions, coreTarget, postTitles, projectId],
  );

  const allWorksLoaded =
    post.work.length === 0 ? true : workIds.length >= post.work.length && workIds.every((id) => workMetaById.has(id));

  const initialWorks = useMemo(() => {
    if (!allWorksLoaded) return EMPTY_ID_SET;
    const list: WorkMeta[] = [];
    for (const id of workIds) {
      const m = workMetaById.get(id);
      if (m) list.push(m);
    }
    return computeInitialOpenWorks({
      works: list,
      parentOf: index.parentOf,
      bossCommentIds: index.bossCommentIds,
      focusId: commentId,
    });
  }, [allWorksLoaded, commentId, index.bossCommentIds, index.parentOf, workIds, workMetaById]);

  const effectiveOpenWorks = storedOpenWorks ?? initialWorks;

  const focusRoot = useMemo(() => {
    if (commentId === null) return null;
    const root = rootOf(commentId, index.parentOf);
    if (root !== null) return root;
    return workIdSet.has(commentId) ? commentId : null;
  }, [commentId, index.parentOf, workIdSet]);

  const jumpKey = commentId !== null && jumpSeq > 0 ? `${commentId}:${jumpSeq}` : null;
  const openedForJumpRef = useRef<string | null>(null);

  // Persist initial open works into the history entry once works load, and unfold any folded piece
  // targeted by an explicit `#c<id>` jump (at most once per jump, so clicking to fold stays folded).
  useLayoutEffect(() => {
    if (storedOpenWorks === undefined && allWorksLoaded) {
      setStoredOpenWorks(initialWorks);
      if (jumpKey !== null && focusRoot !== null && workIdSet.has(focusRoot)) {
        openedForJumpRef.current = jumpKey;
      }
      return;
    }
    if (jumpKey === null) {
      openedForJumpRef.current = null;
      return;
    }
    if (openedForJumpRef.current === jumpKey) return;
    if (focusRoot !== null && workIdSet.has(focusRoot)) {
      openedForJumpRef.current = jumpKey;
      if (!effectiveOpenWorks.has(focusRoot)) {
        setStoredOpenWorks((prev) => {
          const next = new Set(prev ?? effectiveOpenWorks);
          next.add(focusRoot);
          return next;
        });
      }
    }
  }, [
    allWorksLoaded,
    effectiveOpenWorks,
    focusRoot,
    initialWorks,
    jumpKey,
    setStoredOpenWorks,
    storedOpenWorks,
    workIdSet,
  ]);

  // Ordinary (non-work) comments open set: folded pieces never count here.
  const ordinaryIds = useMemo(
    () => collectOrdinaryIds(rootIds, workIdSet, index.ids, index.childrenByParent),
    [index.childrenByParent, index.ids, rootIds, workIdSet],
  );

  const ordinaryFocusId = focusRoot !== null && !workIdSet.has(focusRoot) ? commentId : null;

  const ordinaryPinnedIds = useMemo(() => {
    const list: Id[] = [];
    if (commentWriter !== null) {
      const r = rootOf(commentWriter.id, index.parentOf);
      if (r !== null && !workIdSet.has(r)) list.push(commentWriter.id);
    }
    for (const p of pendingComments) {
      if (p.parent !== null) {
        const r = rootOf(p.parent, index.parentOf);
        if (r !== null && !workIdSet.has(r)) list.push(p.parent);
      }
    }
    return list;
  }, [commentWriter, index.parentOf, pendingComments, workIdSet]);

  const [openState, setOpenState] = useState<{ open: ReadonlySet<Id>; maxId: Id }>(() => ({
    open: mergeOpenSet(initialOpenSet(ordinaryIds, index.parentOf), {
      ids: ordinaryIds,
      prevMaxId: ordinaryIds.at(-1) ?? 0,
      parentOf: index.parentOf,
      focusId: ordinaryFocusId,
      pinnedIds: ordinaryPinnedIds,
    }),
    maxId: ordinaryIds.at(-1) ?? 0,
  }));

  const ordinaryOpenSet = mergeOpenSet(openState.open, {
    ids: ordinaryIds,
    prevMaxId: openState.maxId,
    parentOf: index.parentOf,
    focusId: ordinaryFocusId,
    pinnedIds: ordinaryPinnedIds,
  });
  const currentOrdinaryMaxId = ordinaryIds.at(-1) ?? 0;
  if (ordinaryOpenSet !== openState.open || currentOrdinaryMaxId > openState.maxId) {
    setOpenState({ open: ordinaryOpenSet, maxId: Math.max(openState.maxId, currentOrdinaryMaxId) });
  }

  const handleReportSession = useCallback((memberId: Id, sessionId: Id) => {
    setSessionByMember((prev) => {
      if (prev.get(memberId) === sessionId) return prev;
      const next = new Map(prev);
      next.set(memberId, sessionId);
      return next;
    });
  }, []);

  const handleReportWork = useCallback((meta: WorkMeta) => {
    setWorkMetaById((prev) => {
      const existing = prev.get(meta.id);
      if (existing && existing.title === meta.title && existing.state === meta.state) {
        return prev;
      }
      const next = new Map(prev);
      next.set(meta.id, meta);
      return next;
    });
  }, []);

  // Scroll to `#c<commentId>` at most once per explicit jump; Back/Forward restores scroll without
  // pulling back, incoming comments never pull back or cancel the lit-off timer, and re-jumping to
  // the same `#c<id>` lights it again.
  const jumpedRef = useRef<string | null>(null);
  const litTimerRef = useRef<number>(0);

  useEffect(() => {
    if (commentId === null || jumpKey === null) {
      jumpedRef.current = null;
      return;
    }
    if (jumpedRef.current === jumpKey) return;
    const el = document.getElementById(`c${commentId}`);
    if (!el) return;
    jumpedRef.current = jumpKey;
    jumpTo(el);
    let frame2 = 0;
    const frame1 = requestAnimationFrame(() => {
      const there = document.getElementById(`c${commentId}`);
      if (there) jumpTo(there);
      setLitId((cur) => {
        if (cur === commentId) {
          frame2 = requestAnimationFrame(() => setLitId(commentId));
          return null;
        }
        return commentId;
      });
    });
    if (litTimerRef.current) clearTimeout(litTimerRef.current);
    litTimerRef.current = window.setTimeout(() => {
      litTimerRef.current = 0;
      setLitId((cur) => (cur === commentId ? null : cur));
    }, LIT_DURATION_MS);
    return () => {
      cancelAnimationFrame(frame1);
      if (frame2) cancelAnimationFrame(frame2);
    };
  }, [commentId, effectiveOpenWorks, jumpKey, ordinaryOpenSet]);

  useEffect(() => {
    return () => {
      if (litTimerRef.current) clearTimeout(litTimerRef.current);
    };
  }, []);

  const memberNames = useMemo(() => new Set(members.map((m) => m.name)), [members]);
  const workingSet = useMemo(() => new Set(post.working), [post.working]);

  const handleToggleWork = useCallback(
    (workId: Id) => {
      setStoredOpenWorks((prev) => {
        const next = new Set(prev ?? effectiveOpenWorks);
        if (next.has(workId)) next.delete(workId);
        else next.add(workId);
        return next;
      });
    },
    [effectiveOpenWorks, setStoredOpenWorks],
  );

  const handleExpandHidden = useCallback(
    (hiddenIds: readonly Id[]) => {
      setOpenState((prev) => ({
        ...prev,
        open: expandHidden(prev.open, hiddenIds, index.childrenByParent),
      }));
    },
    [index.childrenByParent],
  );

  const handleToggleWriter = useCallback((id: Id, mode: "reply" | "split") => {
    setCommentWriter((cur) => (cur && cur.id === id && cur.mode === mode ? null : { id, mode }));
  }, []);

  const handleCloseWriter = useCallback(() => {
    setCommentWriter(null);
  }, []);

  const handleEndSubmit = useCallback((body: string) => actions.say(postId, null, body), [actions, postId]);

  const handleOpenPostChanges = useCallback(() => {
    setOpenChanges({ post: postId });
  }, [postId]);

  const handleOpenWorkChanges = useCallback((workId: Id) => {
    setOpenChanges({ work: workId });
  }, []);

  const handleCloseChanges = useCallback(() => {
    setOpenChanges(null);
  }, []);

  const handleBack = useCallback(() => {
    leavePost(projectId);
  }, [projectId]);

  const segments = useMemo(() => buildPostSegments(rootIds, workIds), [rootIds, workIds]);

  const rootPending = pendingByParent.get(null) ?? [];
  const lastSegment = segments.at(-1);
  const appendPendingToLastTree = lastSegment?.kind === "tree" && rootPending.length > 0;
  const hasAnyContent = segments.length > 0 || rootPending.length > 0;
  const moderatorSessionId = sessionByMember.get(post.moderator) ?? null;

  const newer = (post.result !== null ? post.newer : null) ?? null;
  const hasRelated =
    post.origin !== null || post.joined !== null || splitFromPostIds.length > 0 || joinedIntoPostIds.length > 0;

  return (
    <Page
      title={t.post.back}
      onBack={handleBack}
      tools={
        <PostMenu
          projectId={projectId}
          projectMissing={projectMissing}
          post={post}
          t={t}
          onActionError={setActionError}
        />
      }
    >
      {sessionIds.map((sid) => (
        <SessionIndexEntry key={sid} sessionId={sid} onReport={handleReportSession} />
      ))}
      {workIds.map((wid) => (
        <WorkIndexEntry key={wid} workId={wid} onReport={handleReportWork} />
      ))}
      <PostLayout
        side={
          <>
            <SideSection title={t.post.members}>
              <SidebarPerson post={post} memberId={post.moderator} sessionId={moderatorSessionId} t={t} />
              {sessionIds.map((sid) => (
                <SidebarSessionPerson key={sid} post={post} sessionId={sid} t={t} />
              ))}
            </SideSection>
            {workIds.length > 0 && (
              <SideSection title={t.post.progress}>
                {workIds.map((wid) => (
                  <SidebarStep key={wid} projectId={projectId} postN={post.n} workId={wid} t={t} />
                ))}
              </SideSection>
            )}
            <SidebarChanges
              postId={postId}
              direct={post.state !== "done" && post.work.length === 0}
              onOpen={handleOpenPostChanges}
              t={t}
            />
            {hasRelated && (
              <SideSection title={t.post.related}>
                {post.origin && (
                  <RelatedPostLink
                    projectId={projectId}
                    postId={post.origin.post}
                    commentId={post.origin.comment}
                    why={t.post.originWhy}
                    t={t}
                  />
                )}
                {post.joined !== null && (
                  <RelatedPostLink projectId={projectId} postId={post.joined} why={t.post.joinedWhy} t={t} />
                )}
                {splitFromPostIds.map((spId) => (
                  <RelatedPostLink key={`s-${spId}`} projectId={projectId} postId={spId} why={t.post.splitWhy} t={t} />
                ))}
                {joinedIntoPostIds.map((jpId) => (
                  <RelatedPostLink
                    key={`j-${jpId}`}
                    projectId={projectId}
                    postId={jpId}
                    why={t.post.joinedFromWhy}
                    t={t}
                  />
                ))}
              </SideSection>
            )}
            <UsageSection postId={postId} memberById={memberById} t={t} />
          </>
        }
      >
        {/* (away again, with the post left open: it is told anew) */}
        <AwayPanel key={openedSeenAt} post={post} openedSeenAt={openedSeenAt} memberById={memberById} t={t} />
        <PostHead
          id={HEAD_ID}
          title={postHeadTitle(post)}
          meta={t.post.meta(
            post.n,
            t.formatDateTime(post.created_at),
            post.section ? t.sectionName(post.section) : null,
          )}
          result={post.result ?? undefined}
          newer={newer !== null && <RelatedPostLink projectId={projectId} postId={newer} why={t.post.newerWhy} t={t} />}
        >
          <Markdown body={post.body} members={memberNames} youLabel={t.boss} {...mdEnv} />
          {post.origin && (
            <RelatedPostLink
              projectId={projectId}
              postId={post.origin.post}
              commentId={post.origin.comment}
              why={t.post.originWhy}
              t={t}
            />
          )}
          {post.joined !== null && (
            <RelatedPostLink projectId={projectId} postId={post.joined} why={t.post.joinedWhy} t={t} />
          )}
          {actionError && <p role="alert">{actionError}</p>}
        </PostHead>
        {post.state === "done" && post.todo && <PostTodo post={post} t={t} />}

        {hasAnyContent ? (
          <SessionByMemberContext.Provider value={sessionByMember}>
            {segments.map((seg, i) => {
              if (seg.kind === "work") {
                return (
                  <WorkItem
                    key={`w-${seg.id}`}
                    projectId={projectId}
                    post={post}
                    workId={seg.id}
                    open={effectiveOpenWorks.has(seg.id)}
                    workMetaById={workMetaById}
                    memberById={memberById}
                    index={index}
                    memberNames={memberNames}
                    mdEnv={mdEnv}
                    workingSet={workingSet}
                    pendingByParent={pendingByParent}
                    openedSeenAt={openedSeenAt}
                    focusId={focusRoot === seg.id ? commentId : null}
                    litId={litId}
                    commentWriter={commentWriter}
                    onToggle={handleToggleWork}
                    onOpenChanges={handleOpenWorkChanges}
                    onToggleWriter={handleToggleWriter}
                    onCloseWriter={handleCloseWriter}
                    onRetry={actions.retry}
                    t={t}
                  />
                );
              }
              const shownRootIds: Id[] = [];
              const hiddenRootIds: Id[] = [];
              for (const rid of seg.rootIds) {
                if (ordinaryOpenSet.has(rid)) shownRootIds.push(rid);
                else hiddenRootIds.push(rid);
              }
              const attachPending = appendPendingToLastTree && i === segments.length - 1;
              return (
                <Tree key={`t-${seg.rootIds[0]}`}>
                  {hiddenRootIds.length > 0 && (
                    <li>
                      <Button onClick={() => handleExpandHidden(hiddenRootIds)}>
                        {t.post.moreReplies(hiddenRootIds.length)}
                      </Button>
                    </li>
                  )}
                  {shownRootIds.map((cid) => (
                    <CommentNode
                      key={cid}
                      projectId={projectId}
                      post={post}
                      commentId={cid}
                      memberNames={memberNames}
                      mdEnv={mdEnv}
                      workingSet={workingSet}
                      latestByAuthor={index.latestByAuthor}
                      pendingByParent={pendingByParent}
                      openSet={ordinaryOpenSet}
                      openedSeenAt={openedSeenAt}
                      litId={litId}
                      commentWriter={commentWriter}
                      onExpandHidden={handleExpandHidden}
                      onToggleWriter={handleToggleWriter}
                      onCloseWriter={handleCloseWriter}
                      onRetry={actions.retry}
                      t={t}
                    />
                  ))}
                  {attachPending &&
                    rootPending.map((p) => (
                      <PendingSaid
                        key={p.key}
                        pending={p}
                        memberNames={memberNames}
                        mdEnv={mdEnv}
                        t={t}
                        onRetry={actions.retry}
                      />
                    ))}
                </Tree>
              );
            })}
            {!appendPendingToLastTree && rootPending.length > 0 && (
              <Tree>
                {rootPending.map((p) => (
                  <PendingSaid
                    key={p.key}
                    pending={p}
                    memberNames={memberNames}
                    mdEnv={mdEnv}
                    t={t}
                    onRetry={actions.retry}
                  />
                ))}
              </Tree>
            )}
          </SessionByMemberContext.Provider>
        ) : (
          post.state === "doing" &&
          post.retry_at === null &&
          post.waits_for === null && (
            <p role="status" data-tone="calm">
              {t.post.noComments}
            </p>
          )
        )}

        {post.state === "halted" && <Stopped post={post} projectMissing={projectMissing} t={t} />}
        {post.state === "doing" && post.retry_at !== null && <Retrying post={post} t={t} />}
        {post.waits_for !== null && <WaitingFor projectId={projectId} postId={post.waits_for} t={t} />}
        <Composer
          kind="end"
          draftKey={postDraftKey(postId)}
          placeholder={t.post.endPlaceholder}
          sendLabel={t.post.send}
          optimistic
          onSubmit={handleEndSubmit}
          t={t}
        />
      </PostLayout>
      {openChanges && (
        <PostChangesModal
          postId={postId}
          target={openChanges}
          folderMissing={projectMissing}
          onClose={handleCloseChanges}
          t={t}
        />
      )}
    </Page>
  );
}

export function Post({ projectId, postN, commentId }: { projectId: Id; postN: number; commentId: Id | null }) {
  const t = useText();
  const post = usePostByNumber(projectId, postN);
  useWatchPost(post?.id ?? null);

  const handleBack = useCallback(() => {
    leavePost(projectId);
  }, [projectId]);

  if (!post) {
    return (
      <Page title={t.post.back} onBack={handleBack}>
        <Empty action={<Button onClick={handleBack}>{t.empty.backToHome}</Button>}>{t.empty.postNotFound}</Empty>
      </Page>
    );
  }

  return <PostContent key={post.id} projectId={projectId} post={post} commentId={commentId} t={t} />;
}
