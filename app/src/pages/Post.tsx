// Post page (Step 1): read the post, reply tree, inline replies to any comment, sidebar people,
// and direct jump/highlight to `#c<commentId>`.
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import type { Id, Post as PostRowType } from "@quattro/contract";
import { Button, Empty, Page, Person, PostHead, PostLayout, Said, SideSection, Tree, Writer } from "@quattro/kit";
import { createContext, memo, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";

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
  usePostCommentIds,
  usePostSessionIds,
  useProjectMembers,
  useSession,
  useText,
  useWatchPost,
} from "../hooks.tsx";
import { personDoing, postMemberLight } from "./format.ts";
import { Markdown } from "./Markdown.tsx";
import { FOLD_LIMIT } from "./tree.ts";

const ROOT_VISIBLE_MIN = 8;
const FLAT_CHILDREN_KEEP = 40;
const FLAT_CHILDREN_THRESHOLD = 60;
const LIT_DURATION_MS = 1800;

function moreRepliesText(t: Text, count: number): string {
  return t.post.moreReplies(count);
}

/** Walks `comment.parent` upwards via per-row `useComment` subscriptions so `#c<id>` unfolds its ancestors. */
function ResolveAncestors({
  id,
  acc,
  onResolved,
}: {
  id: Id;
  acc: readonly Id[];
  onResolved: (chain: readonly Id[]) => void;
}) {
  const comment = useComment(id);
  const nextParent = comment?.parent ?? null;
  const cycle = nextParent !== null && acc.includes(nextParent);
  const done = !comment || nextParent === null || cycle || acc.length >= 64;

  useEffect(() => {
    if (done) onResolved(acc);
  }, [done, acc, onResolved]);

  if (done || nextParent === null) return null;
  return <ResolveAncestors id={nextParent} acc={[...acc, nextParent]} onResolved={onResolved} />;
}

/** Registers `session.member -> session.id` so each comment subscribes only to its own author's session. */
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

/** Subscribes to `useNow` ONLY for leaf comments authored by a currently working member (1-2 nodes). */
function WorkingLeafSaid({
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
  pendingByParent: ReadonlyMap<Id | null, readonly PendingComment[]>;
  cutoffId: Id;
  focusChain: ReadonlySet<Id>;
  expandedIds: ReadonlySet<Id>;
  litId: Id | null;
  replyingTo: Id | null;
  onExpand: (id: Id) => void;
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
  pendingByParent,
  cutoffId,
  focusChain,
  expandedIds,
  litId,
  replyingTo,
  onExpand,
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
      ? "rest"
      : isWorking
        ? "work"
        : post.state === "done" && comment.author === post.moderator
          ? "done"
          : "rest";
  const face = comment.author === null ? bossFace(t) : memberFace(author, light);
  const tag = comment.author !== null && comment.author === post.moderator ? t.moderator : undefined;

  const pendingHere = pendingByParent.get(commentId) ?? [];
  const isReplyingHere = replyingTo === commentId;
  const isExpanded = expandedIds.has(commentId);
  const pinnedHere = focusChain.has(commentId) || pendingHere.length > 0 || isReplyingHere;

  // Fold older subtrees or giant flat child lists on 600-comment posts until expanded or jumped to.
  let shownChildIds: readonly Id[] = childIds;
  let foldedCount = 0;
  if (cutoffId > 0 && !isExpanded && childIds.length > 0) {
    const newestChild = childIds[childIds.length - 1];
    if (newestChild < cutoffId && !pinnedHere) {
      shownChildIds = [];
      foldedCount = childIds.length;
    } else if (childIds.length > FLAT_CHILDREN_THRESHOLD) {
      const keepStart = childIds.length - FLAT_CHILDREN_KEEP;
      const picked: Id[] = [];
      for (let i = 0; i < childIds.length; i++) {
        const cid = childIds[i];
        if (i >= keepStart || focusChain.has(cid) || replyingTo === cid) picked.push(cid);
      }
      shownChildIds = picked;
      foldedCount = childIds.length - picked.length;
    }
  }

  const hasReplies = foldedCount > 0 || shownChildIds.length > 0 || pendingHere.length > 0 || isReplyingHere;
  let repliesNode: ReactNode = undefined;
  if (hasReplies) {
    repliesNode = (
      <>
        {foldedCount > 0 && (
          <li>
            <Button onClick={() => onExpand(commentId)}>{moreRepliesText(t, foldedCount)}</Button>
          </li>
        )}
        {shownChildIds.map((cid) => (
          <CommentNode
            key={cid}
            post={post}
            commentId={cid}
            memberNames={memberNames}
            workingSet={workingSet}
            pendingByParent={pendingByParent}
            cutoffId={cutoffId}
            focusChain={focusChain}
            expandedIds={expandedIds}
            litId={litId}
            replyingTo={replyingTo}
            onExpand={onExpand}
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

  if (isWorking && childIds.length === 0 && comment.author !== null) {
    return (
      <WorkingLeafSaid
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
      </WorkingLeafSaid>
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
  const allCommentIds = usePostCommentIds(postId);
  const rootIds = useChildCommentIds(postId, null);
  const pendingComments = usePendingComments(postId);
  const sessionIds = usePostSessionIds(postId);
  const actions = useActions();

  const [endDraft, setEndDraft, clearEndDraft] = useDraft(postDraftKey(postId));
  const [replyingTo, setReplyingTo] = useState<Id | null>(null);
  const [rootsExpanded, setRootsExpanded] = useState(false);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<Id>>(() => new Set());
  const [focusChain, setFocusChain] = useState<ReadonlySet<Id>>(() => new Set());
  const [litId, setLitId] = useState<Id | null>(null);
  const [sessionByMember, setSessionByMember] = useState<ReadonlyMap<Id, Id>>(() => new Map());

  const handleReportSession = useCallback((memberId: Id, sessionId: Id) => {
    setSessionByMember((prev) => {
      if (prev.get(memberId) === sessionId) return prev;
      const next = new Map(prev);
      next.set(memberId, sessionId);
      return next;
    });
  }, []);

  const handleResolvedAncestors = useCallback((chain: readonly Id[]) => {
    setFocusChain((prev) => {
      if (prev.size === chain.length && chain.every((id) => prev.has(id))) return prev;
      return new Set(chain);
    });
  }, []);

  // Scroll to `#c<commentId>` once its ancestors are expanded, re-align next frame, and briefly light it.
  useEffect(() => {
    if (commentId === null) return;
    let frame = 0;
    let timer = 0;
    const el = document.getElementById(`c${commentId}`);
    if (el) {
      el.scrollIntoView?.({ block: "center" });
      frame = requestAnimationFrame(() => {
        document.getElementById(`c${commentId}`)?.scrollIntoView?.({ block: "center" });
        setLitId(commentId);
      });
      timer = window.setTimeout(() => setLitId((cur) => (cur === commentId ? null : cur)), LIT_DURATION_MS);
    }
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, [commentId, focusChain, allCommentIds.length]);

  const memberNames = useMemo(() => new Set(members.map((m) => m.name)), [members]);
  const workingSet = useMemo(() => new Set(post.working), [post.working]);

  const pendingByParent = useMemo(() => {
    const map = new Map<Id | null, PendingComment[]>();
    for (const p of pendingComments) {
      let list = map.get(p.parent);
      if (!list) map.set(p.parent, (list = []));
      list.push(p);
    }
    return map;
  }, [pendingComments]);

  const handleExpand = useCallback((id: Id) => {
    setExpandedIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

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

  const cutoffId = allCommentIds.length > FOLD_LIMIT ? allCommentIds[allCommentIds.length - FOLD_LIMIT] : 0;

  let visibleRootIds: readonly Id[] = rootIds;
  let foldedRootCount = 0;
  if (cutoffId > 0 && !rootsExpanded && rootIds.length > ROOT_VISIBLE_MIN) {
    const keepStart = rootIds.length - ROOT_VISIBLE_MIN;
    const picked: Id[] = [];
    for (let i = 0; i < rootIds.length; i++) {
      const rid = rootIds[i];
      if (i >= keepStart || rid >= cutoffId || focusChain.has(rid) || replyingTo === rid || pendingByParent.has(rid)) {
        picked.push(rid);
      }
    }
    visibleRootIds = picked;
    foldedRootCount = rootIds.length - picked.length;
  }

  const rootPending = pendingByParent.get(null) ?? [];
  const hasAnyComments = rootIds.length > 0 || rootPending.length > 0;
  const moderatorSessionId = sessionByMember.get(post.moderator) ?? null;

  return (
    <Page title={t.post.back} onBack={handleBack}>
      {commentId !== null && (
        <ResolveAncestors key={commentId} id={commentId} acc={[commentId]} onResolved={handleResolvedAncestors} />
      )}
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
              {foldedRootCount > 0 && (
                <li>
                  <Button onClick={() => setRootsExpanded(true)}>{moreRepliesText(t, foldedRootCount)}</Button>
                </li>
              )}
              {visibleRootIds.map((cid) => (
                <CommentNode
                  key={cid}
                  post={post}
                  commentId={cid}
                  memberNames={memberNames}
                  workingSet={workingSet}
                  pendingByParent={pendingByParent}
                  cutoffId={cutoffId}
                  focusChain={focusChain}
                  expandedIds={expandedIds}
                  litId={litId}
                  replyingTo={replyingTo}
                  onExpand={handleExpand}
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
