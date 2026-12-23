// Home page (Step 1): start a post, read posts grouped into 进行中 and 已解决, open any post.
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import type { Id, Member } from "@quattro/contract";
import { Button, Empty, Home as HomeColumn, Page, PostGroup, PostRow, Writer } from "@quattro/kit";
import { memo, useCallback, useMemo, useState } from "react";

import {
  bossFace,
  memberFace,
  openPost,
  type PendingPost,
  startDraftKey,
  type Text,
  useActions,
  useDraft,
  useMember,
  usePendingPosts,
  usePost,
  useProject,
  useProjectMembers,
  useProjectPostIds,
  useText,
} from "../hooks.tsx";
import { homeModeratorLight } from "./format.ts";

const SOLVED_INITIAL = 10;

const HomePostRow = memo(function HomePostRow({
  projectId,
  postId,
  memberById,
  t,
}: {
  projectId: Id;
  postId: Id;
  memberById: ReadonlyMap<Id, Member>;
  t: Text;
}) {
  const post = usePost(postId);
  const moderator = useMember(post?.moderator ?? null);
  const lastById = post?.last?.by ?? null;
  const lastMember = useMember(lastById);

  const handleOpen = useCallback(() => {
    if (post) openPost(projectId, post.n);
  }, [projectId, post]);

  if (!post) return null;

  const isDone = post.state === "done";
  const line = isDone && post.result ? post.result : (post.last?.text ?? "");
  const by =
    isDone && post.result
      ? post.last
        ? post.last.by === null
          ? t.boss
          : (lastMember?.name ?? moderator?.name)
        : moderator?.name
      : post.last
        ? post.last.by === null
          ? t.boss
          : lastMember?.name
        : undefined;

  const working = post.working.map((id) => memberFace(memberById.get(id), "work"));
  const work = post.work.length > 0 ? { stages: post.work, label: t.work.beadsLabel(post.work) } : undefined;

  return (
    <PostRow
      face={memberFace(moderator, homeModeratorLight(post))}
      title={post.title}
      by={by}
      line={line}
      working={working}
      work={work}
      section={post.section ? t.sectionName(post.section) : undefined}
      time={t.formatTime(post.active_at)}
      tone={isDone ? "done" : "doing"}
      onOpen={handleOpen}
    />
  );
});

function PendingPostRow({ pending, t, onRetry }: { pending: PendingPost; t: Text; onRetry: (key: string) => void }) {
  const title = pending.body.trim().split("\n")[0] || t.home.pending;
  const line = pending.error ? `${t.refusal[pending.error.code]} ${t.post.retry}` : t.home.pending;
  return (
    <PostRow
      face={bossFace(t)}
      title={title}
      by={t.boss}
      line={line}
      working={[]}
      time={t.formatTime(pending.created_at)}
      tone="doing"
      pending={!pending.error}
      onOpen={() => {
        if (pending.error) onRetry(pending.key);
      }}
    />
  );
}

export function Home({ projectId }: { projectId: Id }) {
  const t = useText();
  const project = useProject(projectId);
  const members = useProjectMembers(projectId);
  const { doing, done } = useProjectPostIds(projectId);
  const pendingPosts = usePendingPosts(projectId);
  const actions = useActions();
  const [draft, setDraft, clearDraft] = useDraft(startDraftKey(projectId));
  const [showAllDone, setShowAllDone] = useState(false);

  const memberById = useMemo(() => {
    const map = new Map<Id, Member>();
    for (const m of members) map.set(m.id, m);
    return map;
  }, [members]);

  const handleSend = useCallback(() => {
    const body = draft.trim();
    if (!body) return;
    clearDraft();
    void actions.createPost(projectId, body);
  }, [actions, clearDraft, draft, projectId]);

  const doingCount = pendingPosts.length + doing.length;
  const visibleDone = showAllDone ? done : done.slice(0, SOLVED_INITIAL);
  const hiddenDone = done.length - visibleDone.length;
  const isEmpty = doingCount === 0 && done.length === 0;

  return (
    <Page title={project?.name ?? t.appName}>
      <HomeColumn
        writer={
          <Writer
            kind="start"
            face={bossFace(t)}
            value={draft}
            placeholder={t.home.askPlaceholder}
            sendLabel={t.home.send}
            onChange={setDraft}
            onSend={handleSend}
          />
        }
      >
        {isEmpty && <Empty>{t.empty.noPosts}</Empty>}

        {doingCount > 0 && (
          <PostGroup title={t.home.doing} count={doingCount} tone="doing">
            {pendingPosts.map((p) => (
              <PendingPostRow key={p.key} pending={p} t={t} onRetry={actions.retry} />
            ))}
            {doing.map((id) => (
              <HomePostRow key={id} projectId={projectId} postId={id} memberById={memberById} t={t} />
            ))}
          </PostGroup>
        )}

        {done.length > 0 && (
          <PostGroup
            title={t.home.done}
            count={done.length}
            tone="done"
            more={
              hiddenDone > 0 ? <Button onClick={() => setShowAllDone(true)}>{t.home.more(hiddenDone)}</Button> : null
            }
          >
            {visibleDone.map((id) => (
              <HomePostRow key={id} projectId={projectId} postId={id} memberById={memberById} t={t} />
            ))}
          </PostGroup>
        )}
      </HomeColumn>
    </Page>
  );
}
