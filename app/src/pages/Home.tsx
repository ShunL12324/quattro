// Home page (Step 3): start a post (with attachments), search posts & comments in the bar,
// read posts grouped into 等你 / 进行中 / 已解决 with news marks and progress beads, and open any post.
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import type { Found, Id, Member } from "@quattro/contract";
import { Button, Empty, Hit, Home as HomeColumn, Page, PostGroup, PostRow, Search, Writer } from "@quattro/kit";
import { memo, useCallback, useEffect, useMemo, useState } from "react";

import {
  appendFilesToBody,
  bossFace,
  memberFace,
  openPost,
  type PendingPost,
  startDraftKey,
  type Text,
  useActions,
  useAttachments,
  useDraft,
  useMember,
  usePendingPosts,
  usePost,
  usePostError,
  useProject,
  useProjectMembers,
  useProjectPostGroups,
  useText,
} from "../hooks.tsx";
import { homeModeratorLight, postTone } from "./format.ts";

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
  const postError = usePostError(post?.state === "halted" ? postId : null);
  const joinedTarget = usePost(post?.joined ?? null);

  const handleOpen = useCallback(() => {
    if (post) openPost(projectId, post.n);
  }, [projectId, post]);

  if (!post) return null;

  const isDone = post.state === "done";
  const isHalted = post.state === "halted";

  let line: string;
  let by: string | undefined;
  if (isHalted) {
    line = postError ?? t.home.halted;
    by = undefined;
  } else if (isDone && post.result) {
    line = post.result;
    by = post.last ? (post.last.by === null ? t.boss : (lastMember?.name ?? moderator?.name)) : moderator?.name;
  } else if (isDone && post.joined !== null) {
    line = joinedTarget ? `${t.post.joinedWhy} #${joinedTarget.n} ${joinedTarget.title}` : t.post.joined;
    by = undefined;
  } else {
    line = post.last?.text ?? "";
    by = post.last ? (post.last.by === null ? t.boss : lastMember?.name) : undefined;
  }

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
      tone={postTone(post.state)}
      news={post.news}
      onOpen={handleOpen}
    />
  );
});

const SearchHitRow = memo(function SearchHitRow({ projectId, hit, t }: { projectId: Id; hit: Found; t: Text }) {
  const post = usePost(hit.post);
  const handleOpen = useCallback(() => {
    if (post) openPost(projectId, post.n, hit.comment);
  }, [hit.comment, post, projectId]);

  if (!post) return null;
  return (
    <Hit
      n={post.n}
      title={post.title}
      text={hit.text}
      time={t.formatTime(post.active_at)}
      tone={postTone(post.state)}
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
  const { asking, doing, done } = useProjectPostGroups(projectId);
  const pendingPosts = usePendingPosts(projectId);
  const actions = useActions();
  const [draft, setDraft, clearDraft] = useDraft(startDraftKey(projectId));
  const [showAllDone, setShowAllDone] = useState(false);
  const [query, setQuery] = useState("");
  const [searchResult, setSearchResult] = useState<{ query: string; hits: Found[] } | null>(null);

  const handleInsertPaths = useCallback(
    (paths: string) => {
      setDraft(draft ? `${draft} ${paths}` : paths);
    },
    [draft, setDraft],
  );
  const attach = useAttachments(handleInsertPaths);

  const trimmedQuery = query.trim();

  useEffect(() => {
    if (!trimmedQuery) return;
    const controller = new AbortController();
    void actions
      .find(projectId, trimmedQuery, controller.signal)
      .then((hits) => {
        if (!controller.signal.aborted) setSearchResult({ query: trimmedQuery, hits });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSearchResult({ query: trimmedQuery, hits: [] });
      });
    return () => controller.abort();
  }, [actions, projectId, trimmedQuery]);

  const memberById = useMemo(() => {
    const map = new Map<Id, Member>();
    for (const m of members) map.set(m.id, m);
    return map;
  }, [members]);

  const handleSend = useCallback(() => {
    if (attach.uploading) return;
    const uploaded = attach.takeUploaded();
    const body = appendFilesToBody(draft, uploaded);
    if (!body) return;
    clearDraft();
    void actions.createPost(projectId, body);
  }, [actions, attach, clearDraft, draft, projectId]);

  const isSearching = trimmedQuery.length > 0 && searchResult?.query !== trimmedQuery;
  const searchHits = trimmedQuery.length > 0 && searchResult?.query === trimmedQuery ? searchResult.hits : [];

  const doingCount = pendingPosts.length + doing.length;
  const visibleDone = showAllDone ? done : done.slice(0, SOLVED_INITIAL);
  const hiddenDone = done.length - visibleDone.length;
  const isEmpty = asking.length === 0 && doingCount === 0 && done.length === 0;

  return (
    <Page
      title={project?.name ?? t.appName}
      tools={<Search value={query} placeholder={t.home.searchPlaceholder} onChange={setQuery} />}
    >
      <HomeColumn
        writer={
          <Writer
            kind="start"
            face={bossFace(t)}
            value={draft}
            placeholder={t.home.askPlaceholder}
            sendLabel={t.home.send}
            files={attach.files}
            attachLabel={t.post.attachLabel}
            onFiles={attach.onFiles}
            onChange={setDraft}
            onSend={handleSend}
          />
        }
      >
        {attach.error && <p role="alert">{attach.error}</p>}

        {trimmedQuery ? (
          isSearching ? (
            <Empty>{t.home.searching}</Empty>
          ) : searchHits.length === 0 ? (
            <Empty>{t.home.noHits}</Empty>
          ) : (
            searchHits.map((hit) => (
              <SearchHitRow key={`${hit.post}:${hit.comment ?? "p"}`} projectId={projectId} hit={hit} t={t} />
            ))
          )
        ) : (
          <>
            {isEmpty && <Empty>{t.empty.noPosts}</Empty>}

            {asking.length > 0 && (
              <PostGroup title={t.home.asking} count={asking.length} tone="asking">
                {asking.map((id) => (
                  <HomePostRow key={id} projectId={projectId} postId={id} memberById={memberById} t={t} />
                ))}
              </PostGroup>
            )}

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
                  hiddenDone > 0 ? (
                    <Button onClick={() => setShowAllDone(true)}>{t.home.more(hiddenDone)}</Button>
                  ) : null
                }
              >
                {visibleDone.map((id) => (
                  <HomePostRow key={id} projectId={projectId} postId={id} memberById={memberById} t={t} />
                ))}
              </PostGroup>
            )}
          </>
        )}
      </HomeColumn>
    </Page>
  );
}
