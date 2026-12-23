// Post page (Step 1): read the post, reply tree, inline replies to any comment, sidebar people,
// and direct jump/highlight to `#c<commentId>`.
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import type { Id, Post as PostRowType } from "@quattro/contract";
import { Button, Empty, Page, Person, PostHead, PostLayout, Said, SideSection, Tree, Writer } from "@quattro/kit";
import {
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  bossFace,
  memberFace,
  openProject,
  type PendingComment,
  postDraftKey,
  replyDraftKey,
  type Text,
  useActions,
  useChildCommentIds,
  useComment,
  useDraft,
  useMember,
  useNow,
  usePendingComments,
  usePostByNumber,
  usePostCommentIndex,
  usePostSessionIds,
  useProjectMembers,
  useSession,
  useText,
  useWatchPost,
} from "../hooks.tsx";
import { personDoing, postMemberLight } from "./format.ts";
import { Markdown } from "./Markdown.tsx";
import { expandHidden, initialOpenSet, mergeOpenSet } from "./tree.ts";

const LIT_DURATION_MS = 1800;

/** Registers `session.member -> session.id` so the 1-2 working comments read live `now` without re-rendering others. */
function SessionIndexEntry({
  sessionId,
  onReport,
}: {
  sessionId: Id;
  onReport: (memberId: Id, sessionId: Id) => void;
}) {
  const session = useSession(sessionId);
  useEffect(() => {
    if (session) onReport(session.member, session.id);
  }, [session, onReport]);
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
  reply: { label: string; onClick: () => void };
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
  const isReplyingHere = replyingTo === commentId;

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

  const reply = { label: t.post.reply, onClick: handleReplyClick };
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
  const pendingComments = usePendingComments(postId);
  const sessionIds = usePostSessionIds(postId);
  const actions = useActions();

  const [endDraft, setEndDraft, clearEndDraft] = useDraft(postDraftKey(postId));
  const [replyingTo, setReplyingTo] = useState<Id | null>(null);
  const [litId, setLitId] = useState<Id | null>(null);
  const [sessionByMember, setSessionByMember] = useState<ReadonlyMap<Id, Id>>(() => new Map());

  const pendingByParent = useMemo(() => {
    const map = new Map<Id | null, PendingComment[]>();
    for (const p of pendingComments) {
      let list = map.get(p.parent);
      if (!list) map.set(p.parent, (list = []));
      list.push(p);
    }
    return map;
  }, [pendingComments]);

  const pinnedIds = useMemo(() => {
    const list: Id[] = [];
    if (replyingTo !== null) list.push(replyingTo);
    for (const p of pendingComments) if (p.parent !== null) list.push(p.parent);
    return list;
  }, [pendingComments, replyingTo]);

  // Monotonic open set: starts with newest 80 comments + ancestors, adds new comments / focus /
  // pinned replies / user expansions, and never collapses an already-open branch.
  const [openState, setOpenState] = useState<{ open: ReadonlySet<Id>; maxId: Id }>(() => ({
    open: mergeOpenSet(initialOpenSet(index.ids, index.parentOf), {
      ids: index.ids,
      prevMaxId: index.ids.at(-1) ?? 0,
      parentOf: index.parentOf,
      focusId: commentId,
      pinnedIds,
    }),
    maxId: index.ids.at(-1) ?? 0,
  }));

  const openSet = mergeOpenSet(openState.open, {
    ids: index.ids,
    prevMaxId: openState.maxId,
    parentOf: index.parentOf,
    focusId: commentId,
    pinnedIds,
  });
  const currentMaxId = index.ids.at(-1) ?? 0;
  if (openSet !== openState.open || currentMaxId > openState.maxId) {
    setOpenState({ open: openSet, maxId: Math.max(openState.maxId, currentMaxId) });
  }

  const handleReportSession = useCallback((memberId: Id, sessionId: Id) => {
    setSessionByMember((prev) => {
      if (prev.get(memberId) === sessionId) return prev;
      const next = new Map(prev);
      next.set(memberId, sessionId);
      return next;
    });
  }, []);

  // Scroll to `#c<commentId>` at most once per target commentId; incoming comments never pull the
  // reader back or cancel the lit-off timer.
  const jumpedRef = useRef<Id | null>(null);
  const litTimerRef = useRef<number>(0);

  useEffect(() => {
    if (commentId === null) {
      jumpedRef.current = null;
      return;
    }
    if (jumpedRef.current === commentId) return;
    const el = document.getElementById(`c${commentId}`);
    if (!el) return;
    jumpedRef.current = commentId;
    el.scrollIntoView?.({ block: "center" });
    const frame = requestAnimationFrame(() => {
      document.getElementById(`c${commentId}`)?.scrollIntoView?.({ block: "center" });
      setLitId(commentId);
    });
    if (litTimerRef.current) clearTimeout(litTimerRef.current);
    litTimerRef.current = window.setTimeout(() => {
      litTimerRef.current = 0;
      setLitId((cur) => (cur === commentId ? null : cur));
    }, LIT_DURATION_MS);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [commentId, openSet]);

  useEffect(() => {
    return () => {
      if (litTimerRef.current) clearTimeout(litTimerRef.current);
    };
  }, []);

  const memberNames = useMemo(() => new Set(members.map((m) => m.name)), [members]);
  const workingSet = useMemo(() => new Set(post.working), [post.working]);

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
    openProject(projectId);
  }, [projectId]);

  const shownRootIds: Id[] = [];
  const hiddenRootIds: Id[] = [];
  for (const rid of rootIds) {
    if (openSet.has(rid)) shownRootIds.push(rid);
    else hiddenRootIds.push(rid);
  }

  const rootPending = pendingByParent.get(null) ?? [];
  const hasAnyComments = rootIds.length > 0 || rootPending.length > 0;
  const moderatorSessionId = sessionByMember.get(post.moderator) ?? null;

  return (
    <Page title={t.post.back} onBack={handleBack}>
      {sessionIds.map((sid) => (
        <SessionIndexEntry key={sid} sessionId={sid} onReport={handleReportSession} />
      ))}
      <PostLayout
        side={
          <SideSection title={t.post.members}>
            <SidebarPerson post={post} memberId={post.moderator} sessionId={moderatorSessionId} t={t} />
            {sessionIds.map((sid) => (
              <SidebarSessionPerson key={sid} post={post} sessionId={sid} t={t} />
            ))}
          </SideSection>
        }
      >
        <PostHead
          title={post.title}
          meta={t.post.meta(
            post.n,
            t.formatDateTime(post.created_at),
            post.section ? t.sectionName(post.section) : null,
          )}
          result={post.result ?? undefined}
        >
          <Markdown body={post.body} members={memberNames} youLabel={t.boss} />
        </PostHead>

        {hasAnyComments ? (
          <SessionByMemberContext.Provider value={sessionByMember}>
            <Tree>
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
                  openSet={openSet}
                  litId={litId}
                  replyingTo={replyingTo}
                  onExpandHidden={handleExpandHidden}
                  onToggleReply={handleToggleReply}
                  onCloseReply={handleCloseReply}
                  onRetry={actions.retry}
                  t={t}
                />
              ))}
              {rootPending.map((p) => (
                <PendingSaid key={p.key} pending={p} memberNames={memberNames} t={t} onRetry={actions.retry} />
              ))}
            </Tree>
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
    openProject(projectId);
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
