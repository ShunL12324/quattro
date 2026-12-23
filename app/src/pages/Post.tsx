// Post page (Step 2): pieces of work as folded lines and open plates interleaved with ordinary
// comment trees in id order, piece reply writers, sidebar people + progress steps + branch changes,
// and direct jump/highlight to `#c<commentId>` (including unfolding a folded piece).
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import type { Id, Member, Post as PostRowType, Work as WorkRowType } from "@quattro/contract";
import {
  Button,
  Change,
  Empty,
  Page,
  Person,
  PostHead,
  PostLayout,
  Said,
  SideSection,
  Step,
  Tree,
  Work,
  Writer,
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
  type CommentIndex,
  leavePost,
  memberFace,
  openPost,
  type PendingComment,
  postDraftKey,
  replyDraftKey,
  type Text,
  useActions,
  useChildCommentIds,
  useComment,
  useDraft,
  useJumpSeq,
  useMember,
  useNow,
  useOpenWorks,
  usePendingComments,
  usePostByNumber,
  usePostCommentIndex,
  usePostSessionIds,
  usePostWorkIds,
  useProjectMembers,
  useSession,
  useText,
  useWatchPost,
  useWork,
} from "../hooks.tsx";
import {
  hasBranchChange,
  personDoing,
  postHeadTitle,
  postMemberLight,
  sumBranches,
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
const EMPTY_ID_SET: ReadonlySet<Id> = new Set();

type WorkMeta = Pick<WorkRowType, "id" | "title" | "state" | "branch">;

function sameBranch(a: WorkRowType["branch"], b: WorkRowType["branch"]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.files === b.files && a.added === b.added && a.removed === b.removed;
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

/** Tracks per-work `{ id, title, state, branch }` without waking `PostContent` when only `last` text changes. */
function WorkIndexEntry({ workId, onReport }: { workId: Id; onReport: (meta: WorkMeta) => void }) {
  const work = useWork(workId);
  useLayoutEffect(() => {
    if (work) onReport({ id: work.id, title: work.title, state: work.state, branch: work.branch });
  }, [work, onReport]);
  return null;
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
  const light = postMemberLight(post, activeSession, memberId);
  const tag = memberId === post.moderator ? t.moderator : undefined;
  const doing = personDoing(post, activeSession, nowLine, t.post);
  return <Person face={memberFace(member, light)} tag={tag} doing={doing} />;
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
  if (!session || session.member === post.moderator) return null;
  const light = postMemberLight(post, session, session.member);
  const doing = personDoing(post, session, nowLine, t.post);
  return <Person face={memberFace(member, light)} doing={doing} />;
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
  return <Step title={work.title} stage={work.state} label={t.work.stage[work.state]} onOpen={handleOpen} />;
});

function InlineReplyWriter({
  postId,
  parentId,
  t,
  onClose,
}: {
  postId: Id;
  parentId: Id;
  t: Text;
  onClose: () => void;
}) {
  const actions = useActions();
  const [draft, setDraft, clearDraft] = useDraft(replyDraftKey(postId, parentId));

  const handleSend = useCallback(() => {
    const body = draft.trim();
    if (!body) return;
    clearDraft();
    onClose();
    void actions.say(postId, parentId, body);
  }, [actions, clearDraft, draft, onClose, parentId, postId]);

  return (
    <li>
      <Writer
        kind="reply"
        face={bossFace(t)}
        value={draft}
        placeholder={t.post.replyPlaceholder}
        sendLabel={t.post.send}
        autoFocus
        onChange={setDraft}
        onSend={handleSend}
        onEscape={onClose}
      />
    </li>
  );
}

/** Reply writer at the bottom of an open `Work` plate; answers that piece's comment with its own draft. */
function WorkReplyWriter({ postId, workId, t }: { postId: Id; workId: Id; t: Text }) {
  const actions = useActions();
  const [draft, setDraft, clearDraft] = useDraft(replyDraftKey(postId, workId));

  const handleSend = useCallback(() => {
    const body = draft.trim();
    if (!body) return;
    clearDraft();
    void actions.say(postId, workId, body);
  }, [actions, clearDraft, draft, postId, workId]);

  return (
    <Writer
      kind="reply"
      face={bossFace(t)}
      value={draft}
      placeholder={t.work.replyPlaceholder}
      sendLabel={t.post.send}
      onChange={setDraft}
      onSend={handleSend}
    />
  );
}

function PendingSaid({
  pending,
  memberNames,
  t,
  onRetry,
}: {
  pending: PendingComment;
  memberNames: ReadonlySet<string>;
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
      <Markdown body={pending.body} members={memberNames} youLabel={t.boss} />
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
  reply,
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
  reply?: { label: string; onClick: () => void };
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
      reply={reply}
      replies={replies}
    >
      {children}
    </Said>
  );
}

interface CommentNodeProps {
  post: PostRowType;
  commentId: Id;
  /** True for the root comment of an open `Work` (the piece already has its own reply writer below the tree). */
  isWorkRoot?: boolean;
  memberNames: ReadonlySet<string>;
  workingSet: ReadonlySet<Id>;
  latestByAuthor: ReadonlyMap<Id, Id>;
  pendingByParent: ReadonlyMap<Id | null, readonly PendingComment[]>;
  openSet: ReadonlySet<Id>;
  litId: Id | null;
  replyingTo: Id | null;
  onExpandHidden: (hiddenIds: readonly Id[]) => void;
  onToggleReply: (id: Id) => void;
  onCloseReply: () => void;
  onRetry: (key: string) => void;
  t: Text;
}

const CommentNode = memo(function CommentNode({
  post,
  commentId,
  isWorkRoot,
  memberNames,
  workingSet,
  latestByAuthor,
  pendingByParent,
  openSet,
  litId,
  replyingTo,
  onExpandHidden,
  onToggleReply,
  onCloseReply,
  onRetry,
  t,
}: CommentNodeProps) {
  const comment = useComment(commentId);
  const author = useMember(comment?.author ?? null);
  const childIds = useChildCommentIds(post.id, commentId);

  const handleReplyClick = useCallback(() => {
    onToggleReply(commentId);
  }, [commentId, onToggleReply]);

  if (!comment) return null;

  const isWorking = comment.author !== null && workingSet.has(comment.author);
  const light =
    comment.author === null
      ? "done"
      : isWorking
        ? "work"
        : post.state === "done" && comment.author === post.moderator
          ? "done"
          : "rest";
  const face = comment.author === null ? bossFace(t) : memberFace(author, light);
  const tag = comment.author !== null && comment.author === post.moderator ? t.moderator : undefined;
  const isWorkingLatest = isWorking && comment.author !== null && latestByAuthor.get(comment.author) === comment.id;

  const pendingHere = pendingByParent.get(commentId) ?? [];
  const isReplyingHere = !isWorkRoot && replyingTo === commentId;

  const shownChildIds: Id[] = [];
  const hiddenChildIds: Id[] = [];
  for (const cid of childIds) {
    if (openSet.has(cid)) shownChildIds.push(cid);
    else hiddenChildIds.push(cid);
  }

  const hasReplies = hiddenChildIds.length > 0 || shownChildIds.length > 0 || pendingHere.length > 0 || isReplyingHere;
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
            post={post}
            commentId={cid}
            memberNames={memberNames}
            workingSet={workingSet}
            latestByAuthor={latestByAuthor}
            pendingByParent={pendingByParent}
            openSet={openSet}
            litId={litId}
            replyingTo={replyingTo}
            onExpandHidden={onExpandHidden}
            onToggleReply={onToggleReply}
            onCloseReply={onCloseReply}
            onRetry={onRetry}
            t={t}
          />
        ))}
        {pendingHere.map((p) => (
          <PendingSaid key={p.key} pending={p} memberNames={memberNames} t={t} onRetry={onRetry} />
        ))}
        {isReplyingHere && <InlineReplyWriter postId={post.id} parentId={commentId} t={t} onClose={onCloseReply} />}
      </>
    );
  }

  const reply = isWorkRoot ? undefined : { label: t.post.reply, onClick: handleReplyClick };
  const body = <Markdown body={comment.body} members={memberNames} youLabel={t.boss} />;

  if (isWorkingLatest && comment.author !== null) {
    return (
      <WorkingLatestSaid
        memberId={comment.author}
        id={`c${comment.id}`}
        face={face}
        tag={tag}
        time={t.formatDateTime(comment.created_at)}
        lit={litId === comment.id}
        reply={reply}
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
      reply={reply}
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
  post,
  workId,
  index,
  memberNames,
  workingSet,
  pendingByParent,
  focusId,
  litId,
  replyingTo,
  onToggleReply,
  onCloseReply,
  onRetry,
  t,
}: {
  post: PostRowType;
  workId: Id;
  index: CommentIndex;
  memberNames: ReadonlySet<string>;
  workingSet: ReadonlySet<Id>;
  pendingByParent: ReadonlyMap<Id | null, readonly PendingComment[]>;
  focusId: Id | null;
  litId: Id | null;
  replyingTo: Id | null;
  onToggleReply: (id: Id) => void;
  onCloseReply: () => void;
  onRetry: (key: string) => void;
  t: Text;
}) {
  const subtreeIds = useMemo(() => collectSubtreeIds(workId, index.childrenByParent), [workId, index.childrenByParent]);

  const pinnedIds = useMemo(() => {
    const list: Id[] = [workId];
    if (replyingTo !== null && rootOf(replyingTo, index.parentOf) === workId) list.push(replyingTo);
    for (const parent of pendingByParent.keys()) {
      if (parent !== null && rootOf(parent, index.parentOf) === workId) list.push(parent);
    }
    return list;
  }, [index.parentOf, pendingByParent, replyingTo, workId]);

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

  return (
    <>
      <Tree>
        <CommentNode
          post={post}
          commentId={workId}
          isWorkRoot
          memberNames={memberNames}
          workingSet={workingSet}
          latestByAuthor={index.latestByAuthor}
          pendingByParent={pendingByParent}
          openSet={openSet}
          litId={litId}
          replyingTo={replyingTo}
          onExpandHidden={handleExpandHidden}
          onToggleReply={onToggleReply}
          onCloseReply={onCloseReply}
          onRetry={onRetry}
          t={t}
        />
      </Tree>
      <WorkReplyWriter postId={post.id} workId={workId} t={t} />
    </>
  );
}

const WorkItem = memo(function WorkItem({
  post,
  workId,
  open,
  workMetaById,
  memberById,
  index,
  memberNames,
  workingSet,
  pendingByParent,
  focusId,
  litId,
  replyingTo,
  onToggle,
  onToggleReply,
  onCloseReply,
  onRetry,
  t,
}: {
  post: PostRowType;
  workId: Id;
  open: boolean;
  workMetaById: ReadonlyMap<Id, WorkMeta>;
  memberById: ReadonlyMap<Id, Member>;
  index: CommentIndex;
  memberNames: ReadonlySet<string>;
  workingSet: ReadonlySet<Id>;
  pendingByParent: ReadonlyMap<Id | null, readonly PendingComment[]>;
  focusId: Id | null;
  litId: Id | null;
  replyingTo: Id | null;
  onToggle: (workId: Id) => void;
  onToggleReply: (id: Id) => void;
  onCloseReply: () => void;
  onRetry: (key: string) => void;
  t: Text;
}) {
  const work = useWork(workId);
  const owner = useMember(work?.owner ?? null);
  const sessionByMember = useContext(SessionByMemberContext);
  const ownerSessionId = work ? (sessionByMember.get(work.owner) ?? null) : null;
  const ownerSession = useSession(ownerSessionId ?? -1);

  const handleToggle = useCallback(() => {
    onToggle(workId);
  }, [onToggle, workId]);

  if (!work) return null;

  const activeOwnerSession = ownerSessionId !== null ? ownerSession : undefined;
  const face = memberFace(owner, workOwnerLight(work, activeOwnerSession));
  const helperNames = work.helpers.map((id) => memberById.get(id)?.name ?? "?");
  const who = t.work.who(owner?.name ?? "?", helperNames, work.state === "done");
  const line = workLine(work, workMetaById, t.work.waitingFor);
  const change = hasBranchChange(work.branch) ? (
    <Change files={t.work.files(work.branch.files)} added={work.branch.added} removed={work.branch.removed} />
  ) : undefined;

  return (
    <Work
      face={face}
      title={work.title}
      who={who}
      line={line}
      stage={work.state}
      change={change}
      open={open}
      onToggle={handleToggle}
    >
      {open && (
        <WorkBody
          post={post}
          workId={work.id}
          index={index}
          memberNames={memberNames}
          workingSet={workingSet}
          pendingByParent={pendingByParent}
          focusId={focusId}
          litId={litId}
          replyingTo={replyingTo}
          onToggleReply={onToggleReply}
          onCloseReply={onCloseReply}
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
  const members = useProjectMembers(projectId);
  const index = usePostCommentIndex(postId);
  const rootIds = useChildCommentIds(postId, null);
  const workIds = usePostWorkIds(postId);
  const pendingComments = usePendingComments(postId);
  const sessionIds = usePostSessionIds(postId);
  const actions = useActions();
  const jumpSeq = useJumpSeq();
  const [storedOpenWorks, setStoredOpenWorks] = useOpenWorks(postId);

  const [endDraft, setEndDraft, clearEndDraft] = useDraft(postDraftKey(postId));
  const [replyingTo, setReplyingTo] = useState<Id | null>(null);
  const [litId, setLitId] = useState<Id | null>(null);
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
    if (replyingTo !== null) {
      const r = rootOf(replyingTo, index.parentOf);
      if (r !== null && !workIdSet.has(r)) list.push(replyingTo);
    }
    for (const p of pendingComments) {
      if (p.parent !== null) {
        const r = rootOf(p.parent, index.parentOf);
        if (r !== null && !workIdSet.has(r)) list.push(p.parent);
      }
    }
    return list;
  }, [index.parentOf, pendingComments, replyingTo, workIdSet]);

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
      if (
        existing &&
        existing.title === meta.title &&
        existing.state === meta.state &&
        sameBranch(existing.branch, meta.branch)
      ) {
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
    el.scrollIntoView?.({ block: "center" });
    let frame2 = 0;
    const frame1 = requestAnimationFrame(() => {
      document.getElementById(`c${commentId}`)?.scrollIntoView?.({ block: "center" });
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

  const handleToggleReply = useCallback((id: Id) => {
    setReplyingTo((cur) => (cur === id ? null : id));
  }, []);

  const handleCloseReply = useCallback(() => {
    setReplyingTo(null);
  }, []);

  const handleSendEnd = useCallback(() => {
    const body = endDraft.trim();
    if (!body) return;
    clearEndDraft();
    void actions.say(postId, null, body);
  }, [actions, clearEndDraft, endDraft, postId]);

  const handleBack = useCallback(() => {
    leavePost(projectId);
  }, [projectId]);

  const segments = useMemo(() => buildPostSegments(rootIds, workIds), [rootIds, workIds]);
  const branchTotals = useMemo(() => sumBranches(workMetaById.values()), [workMetaById]);

  const rootPending = pendingByParent.get(null) ?? [];
  const lastSegment = segments.at(-1);
  const appendPendingToLastTree = lastSegment?.kind === "tree" && rootPending.length > 0;
  const hasAnyContent = segments.length > 0 || rootPending.length > 0;
  const moderatorSessionId = sessionByMember.get(post.moderator) ?? null;

  return (
    <Page title={t.post.back} onBack={handleBack}>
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
            {branchTotals && (
              <SideSection title={t.post.changes}>
                <Change
                  files={t.work.files(branchTotals.files)}
                  added={branchTotals.added}
                  removed={branchTotals.removed}
                />
              </SideSection>
            )}
          </>
        }
      >
        <PostHead
          title={postHeadTitle(post)}
          meta={t.post.meta(
            post.n,
            t.formatDateTime(post.created_at),
            post.section ? t.sectionName(post.section) : null,
          )}
          result={post.result ?? undefined}
        >
          <Markdown body={post.body} members={memberNames} youLabel={t.boss} />
        </PostHead>

        {hasAnyContent ? (
          <SessionByMemberContext.Provider value={sessionByMember}>
            {segments.map((seg, i) => {
              if (seg.kind === "work") {
                return (
                  <WorkItem
                    key={`w-${seg.id}`}
                    post={post}
                    workId={seg.id}
                    open={effectiveOpenWorks.has(seg.id)}
                    workMetaById={workMetaById}
                    memberById={memberById}
                    index={index}
                    memberNames={memberNames}
                    workingSet={workingSet}
                    pendingByParent={pendingByParent}
                    focusId={focusRoot === seg.id ? commentId : null}
                    litId={litId}
                    replyingTo={replyingTo}
                    onToggle={handleToggleWork}
                    onToggleReply={handleToggleReply}
                    onCloseReply={handleCloseReply}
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
                      post={post}
                      commentId={cid}
                      memberNames={memberNames}
                      workingSet={workingSet}
                      latestByAuthor={index.latestByAuthor}
                      pendingByParent={pendingByParent}
                      openSet={ordinaryOpenSet}
                      litId={litId}
                      replyingTo={replyingTo}
                      onExpandHidden={handleExpandHidden}
                      onToggleReply={handleToggleReply}
                      onCloseReply={handleCloseReply}
                      onRetry={actions.retry}
                      t={t}
                    />
                  ))}
                  {attachPending &&
                    rootPending.map((p) => (
                      <PendingSaid key={p.key} pending={p} memberNames={memberNames} t={t} onRetry={actions.retry} />
                    ))}
                </Tree>
              );
            })}
            {!appendPendingToLastTree && rootPending.length > 0 && (
              <Tree>
                {rootPending.map((p) => (
                  <PendingSaid key={p.key} pending={p} memberNames={memberNames} t={t} onRetry={actions.retry} />
                ))}
              </Tree>
            )}
          </SessionByMemberContext.Provider>
        ) : (
          <Empty>{t.post.noComments}</Empty>
        )}

        <Writer
          kind="end"
          face={bossFace(t)}
          value={endDraft}
          placeholder={t.post.endPlaceholder}
          sendLabel={t.post.send}
          onChange={setEndDraft}
          onSend={handleSendEnd}
        />
      </PostLayout>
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
