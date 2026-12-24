// Home page (Step 3): start a post (with attachments), search posts & comments in the bar
// (remembering the search query per project while the window lives), read posts grouped into
// 等你 / 进行中 / 有新的 / 已解决 with counts of new comments and progress beads, and open any post.
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import type { Found, Id, Member } from "@quattro/contract";
import { Button, Empty, Hit, Home as HomeColumn, Notice, Page, PostGroup, PostRow, Search, Select } from "@quattro/kit";
import { memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import {
  bossFace,
  memberFace,
  openPost,
  type PendingPost,
  startDraftKey,
  type Text,
  useActions,
  useHomeGroups,
  useMember,
  usePendingPosts,
  usePost,
  usePostByNumber,
  useProject,
  useProjectMembers,
  useProjectPostSections,
  useProjectTodoIds,
  useText,
} from "../hooks.tsx";
import { Composer } from "./Composer.tsx";
import { homeModeratorLight, postTone, retryWhy, stoppedWhy, toYou } from "./format.ts";

const SOLVED_INITIAL = 10;
// Unread results pile up: only the newest are listed at first.
const NEWS_INITIAL = 5;

// Remember the search query, section filter and todo filter per project in memory while the window lives so
// returning from a hit keeps the same view on screen.
const searchByProject = new Map<Id, string>();
const sectionByProject = new Map<Id, string>();
const todoOnlyByProject = new Map<Id, boolean>();
const searchListeners = new Set<() => void>();

function subscribeSearch(cb: () => void): () => void {
  searchListeners.add(cb);
  return () => searchListeners.delete(cb);
}

function setProjectSearch(projectId: Id, value: string): void {
  if ((searchByProject.get(projectId) ?? "") === value) return;
  if (value) searchByProject.set(projectId, value);
  else searchByProject.delete(projectId);
  for (const fn of [...searchListeners]) fn();
}

function setProjectSection(projectId: Id, value: string): void {
  if ((sectionByProject.get(projectId) ?? "") === value) return;
  if (value) sectionByProject.set(projectId, value);
  else sectionByProject.delete(projectId);
  for (const fn of [...searchListeners]) fn();
}

function setProjectTodoOnly(projectId: Id, value: boolean): void {
  if ((todoOnlyByProject.get(projectId) ?? false) === value) return;
  if (value) todoOnlyByProject.set(projectId, true);
  else todoOnlyByProject.delete(projectId);
  for (const fn of [...searchListeners]) fn();
}

function useProjectSearch(projectId: Id): readonly [string, (value: string) => void] {
  const query = useSyncExternalStore(
    subscribeSearch,
    () => searchByProject.get(projectId) ?? "",
    () => "",
  );
  const setQuery = useCallback((value: string) => setProjectSearch(projectId, value), [projectId]);
  return [query, setQuery] as const;
}

function useProjectSection(projectId: Id): readonly [string, (value: string) => void] {
  const section = useSyncExternalStore(
    subscribeSearch,
    () => sectionByProject.get(projectId) ?? "",
    () => "",
  );
  const setSection = useCallback((value: string) => setProjectSection(projectId, value), [projectId]);
  return [section, setSection] as const;
}

function useProjectTodoOnly(projectId: Id): readonly [boolean, (value: boolean) => void] {
  const todoOnly = useSyncExternalStore(
    subscribeSearch,
    () => todoOnlyByProject.get(projectId) ?? false,
    () => false,
  );
  const setTodoOnly = useCallback((value: boolean) => setProjectTodoOnly(projectId, value), [projectId]);
  return [todoOnly, setTodoOnly] as const;
}

/** Clears remembered in-memory Home search queries and filters between unit tests. */
export function _resetHomeSearchForTests(): void {
  if (searchByProject.size === 0 && sectionByProject.size === 0 && todoOnlyByProject.size === 0) return;
  searchByProject.clear();
  sectionByProject.clear();
  todoOnlyByProject.clear();
  for (const fn of [...searchListeners]) fn();
}

const HomePostRow = memo(function HomePostRow({
  projectId,
  projectMissing,
  postId,
  memberById,
  t,
}: {
  projectId: Id;
  projectMissing: boolean;
  postId: Id;
  memberById: ReadonlyMap<Id, Member>;
  t: Text;
}) {
  const post = usePost(postId);
  const moderator = useMember(post?.moderator ?? null);
  const lastById = post?.last?.by ?? null;
  const lastMember = useMember(lastById);
  const joinedTarget = usePost(post?.joined ?? null);
  const newer = usePost(post?.newer ?? null);
  const waitsFor = usePost(post?.waits_for ?? null);
  // (a post joined into this one comes as a comment that starts with a line of only its number)
  const numberOnly = /^#(\d+)$/.exec(post?.last?.text ?? "");
  const mentioned = usePostByNumber(projectId, numberOnly ? Number(numberOnly[1]) : null);
  const joinedHere = post && mentioned?.joined === post.id ? mentioned : undefined;
  const { seen } = useActions();

  const handleOpen = useCallback(() => {
    if (!post) return;
    if (joinedTarget) {
      // It goes on over there; this one is not opened, so it would stay new.
      if (post.news || post.fresh > 0) void seen(post.id);
      openPost(projectId, joinedTarget.n);
    } else {
      openPost(projectId, post.n);
    }
  }, [projectId, post, joinedTarget, seen]);

  if (!post) return null;

  const isDone = post.state === "done";
  const isHalted = post.state === "halted";
  const isRetrying = post.state === "doing" && post.retry_at !== null;

  let line: string;
  let by: string | undefined;
  if (isHalted) {
    line = stoppedWhy(post.error, t.stop, projectMissing).line;
    by = undefined;
  } else if (isRetrying && post.retry_at !== null) {
    line = retryWhy(post.error, post.retry_at, t.retry).line;
    by = undefined;
  } else if (waitsFor) {
    line = t.waits.line(waitsFor.n);
    by = undefined;
  } else if (post.state === "doing") {
    line = t.home.activity(
      post.working.flatMap((id) => {
        const member = memberById.get(id);
        return member ? [{ name: member.name, title: post.working_on?.[id] }] : [];
      }),
    );
  } else if (isDone && post.result) {
    line = newer ? `${t.post.newer(newer.n)} · ${post.result}` : post.result;
    by = post.last ? (post.last.by === null ? t.boss : (lastMember?.name ?? moderator?.name)) : moderator?.name;
  } else if (isDone && post.joined !== null) {
    line = joinedTarget ? `${t.post.joinedWhy} #${joinedTarget.n} ${joinedTarget.title}` : t.post.joined;
    by = undefined;
  } else if (joinedHere) {
    line = t.post.joinedHere(joinedHere.n, joinedHere.title);
    by = undefined;
  } else {
    line = toYou(post.last?.text ?? "", t.boss);
    by = post.last ? (post.last.by === null ? t.boss : lastMember?.name) : undefined;
  }

  // (the moderator's face is at the row's head already)
  const working = post.working
    .filter((id) => id !== post.moderator)
    .map((id) => memberFace(memberById.get(id), "work"));
  const work = post.work.length > 0 ? { stages: post.work, label: t.work.beadsLabel(post.work) } : undefined;

  const freshText = post.fresh > 0 ? t.home.fresh(post.fresh) : undefined;
  const mark = isDone && post.todo ? (freshText ? `${t.home.todo} · ${freshText}` : t.home.todo) : freshText;

  return (
    <PostRow
      id={post.key}
      n={post.n}
      face={memberFace(moderator, homeModeratorLight(post))}
      title={post.title}
      by={by}
      line={line}
      working={working}
      work={work}
      section={post.section ? t.sectionName(post.section) : undefined}
      time={t.formatTime(post.active_at)}
      tone={postTone(post.state)}
      news={post.state !== "doing" && (post.news || post.fresh > 0)}
      fresh={mark}
      onOpen={handleOpen}
    />
  );
});

const SearchHitRow = memo(function SearchHitRow({ projectId, hit, t }: { projectId: Id; hit: Found; t: Text }) {
  const post = usePost(hit.post);
  const newer = usePost(post?.newer ?? null);
  const handleOpen = useCallback(() => {
    if (post) openPost(projectId, post.n, hit.comment);
  }, [hit.comment, post, projectId]);

  if (!post) return null;
  const mark = [
    post.state === "done" && post.todo && t.home.todo,
    post.result !== null && newer && t.post.newer(newer.n),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Hit
      n={post.n}
      title={post.title}
      by={hit.comment === null ? undefined : (hit.by ?? t.boss)}
      text={hit.text}
      time={t.formatTime(post.active_at)}
      state={mark || t.post.state[post.state]}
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
      id={pending.key}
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
  const { asking: allAsking, news: allNews, doing: allDoing, done: allDone } = useHomeGroups(projectId);
  const postSections = useProjectPostSections(projectId);
  const todoIds = useProjectTodoIds(projectId);
  const pendingPosts = usePendingPosts(projectId);
  const actions = useActions();
  const [showAllDone, setShowAllDone] = useState(false);
  const [showAllNews, setShowAllNews] = useState(false);
  const [query, setQuery] = useProjectSearch(projectId);
  const [selectedSection, setSection] = useProjectSection(projectId);
  const [onlyTodo, setOnlyTodo] = useProjectTodoOnly(projectId);
  const [searchResult, setSearchResult] = useState<{
    query: string;
    section: string;
    hits: Found[];
    more: boolean;
    near: boolean;
  } | null>(null);

  const sectionOptions = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const s of project?.sections ?? []) {
      if (s && !seen.has(s)) {
        seen.add(s);
        names.push(s);
      }
    }
    for (const s of postSections.values()) {
      if (s && !seen.has(s)) {
        seen.add(s);
        names.push(s);
      }
    }
    return names.map((s) => ({ value: s, label: t.sectionName(s) }));
  }, [postSections, project?.sections, t]);

  const activeSection = sectionOptions.some((o) => o.value === selectedSection) ? selectedSection : "";
  const trimmedQuery = query.trim();

  useEffect(() => {
    if (!trimmedQuery) return;
    const controller = new AbortController();
    void actions
      .find(projectId, trimmedQuery, controller.signal, activeSection || null)
      .then((res) => {
        if (!controller.signal.aborted) {
          setSearchResult({ query: trimmedQuery, section: activeSection, ...res });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setSearchResult({ query: trimmedQuery, section: activeSection, hits: [], more: false, near: false });
        }
      });
    return () => controller.abort();
  }, [actions, activeSection, projectId, trimmedQuery]);

  const memberById = useMemo(() => {
    const map = new Map<Id, Member>();
    for (const m of members) map.set(m.id, m);
    return map;
  }, [members]);

  const handleCreatePost = useCallback((body: string) => actions.createPost(projectId, body), [actions, projectId]);

  const filterIds = useCallback(
    (ids: readonly Id[]) =>
      activeSection || onlyTodo
        ? ids.filter(
            (id) => (!activeSection || postSections.get(id) === activeSection) && (!onlyTodo || todoIds.has(id)),
          )
        : ids,
    [activeSection, onlyTodo, postSections, todoIds],
  );
  const asking = useMemo(() => filterIds(allAsking), [allAsking, filterIds]);
  const news = useMemo(() => filterIds(allNews), [allNews, filterIds]);
  const doing = useMemo(() => filterIds(allDoing), [allDoing, filterIds]);
  const done = useMemo(() => filterIds(allDone), [allDone, filterIds]);
  const visiblePending = activeSection || onlyTodo ? [] : pendingPosts;

  const searchMatches = searchResult?.query === trimmedQuery && searchResult?.section === activeSection;
  const isSearching = trimmedQuery.length > 0 && !searchMatches;
  const searchHits = useMemo(() => {
    if (trimmedQuery.length === 0 || !searchMatches) return [];
    return onlyTodo ? searchResult.hits.filter((hit) => todoIds.has(hit.post)) : searchResult.hits;
  }, [onlyTodo, searchMatches, searchResult, todoIds, trimmedQuery.length]);
  const searchMore = trimmedQuery.length > 0 && searchMatches && searchResult.more;
  const searchNear = trimmedQuery.length > 0 && searchMatches && searchResult.near;

  const todoCount = todoIds.size;
  const doingCount = visiblePending.length + doing.length;
  const projectMissing = project?.missing ?? false;
  const visibleDone = showAllDone ? done : done.slice(0, SOLVED_INITIAL);
  const visibleNews = showAllNews ? news : news.slice(0, NEWS_INITIAL);
  const hiddenNews = news.length - visibleNews.length;
  const hiddenDone = done.length - visibleDone.length;
  const isEmpty = asking.length === 0 && news.length === 0 && doingCount === 0 && done.length === 0;

  return (
    <Page
      title={project?.name ?? t.appName}
      tools={
        <>
          {(todoCount > 0 || onlyTodo) && (
            <Button tone={onlyTodo ? "primary" : "plain"} onClick={() => setOnlyTodo(!onlyTodo)}>
              {t.home.todoFilter(todoCount)}
            </Button>
          )}
          {sectionOptions.length > 0 && (
            <Select
              label={t.home.sectionFilter}
              value={activeSection}
              active={activeSection !== ""}
              options={[{ value: "", label: t.home.allSections }, ...sectionOptions]}
              onChange={setSection}
            />
          )}
          <Search value={query} placeholder={t.home.searchPlaceholder} onChange={setQuery} />
        </>
      }
    >
      <HomeColumn
        writer={
          <Composer
            kind="start"
            draftKey={startDraftKey(projectId)}
            placeholder={t.home.askPlaceholder}
            sendLabel={t.home.send}
            optimistic
            onSubmit={handleCreatePost}
            t={t}
          />
        }
      >
        {trimmedQuery ? (
          isSearching ? (
            <Empty>{t.home.searching}</Empty>
          ) : searchHits.length === 0 ? (
            <Empty>{t.home.noHits}</Empty>
          ) : (
            <>
              {searchNear && <Notice>{t.home.searchNear}</Notice>}
              {searchHits.map((hit) => (
                <SearchHitRow key={`${hit.post}:${hit.comment ?? "p"}`} projectId={projectId} hit={hit} t={t} />
              ))}
              {searchMore && <Notice>{t.home.searchMore}</Notice>}
            </>
          )
        ) : (
          <>
            {isEmpty &&
              (onlyTodo ? (
                <Empty
                  action={
                    <Button
                      onClick={() => {
                        setOnlyTodo(false);
                        if (activeSection) setSection("");
                      }}
                    >
                      {t.home.allPosts}
                    </Button>
                  }
                >
                  {t.home.noTodoPosts}
                </Empty>
              ) : activeSection ? (
                <Empty action={<Button onClick={() => setSection("")}>{t.home.allSections}</Button>}>
                  {t.home.noSectionPosts}
                </Empty>
              ) : (
                <Empty>{t.empty.noPosts}</Empty>
              ))}

            {asking.length > 0 && (
              <PostGroup title={t.home.asking} count={asking.length} tone="asking">
                {asking.map((id) => (
                  <HomePostRow
                    key={id}
                    projectId={projectId}
                    projectMissing={projectMissing}
                    postId={id}
                    memberById={memberById}
                    t={t}
                  />
                ))}
              </PostGroup>
            )}

            {doingCount > 0 && (
              <PostGroup title={t.home.doing} count={doingCount} tone="doing">
                {visiblePending.map((p) => (
                  <PendingPostRow key={p.key} pending={p} t={t} onRetry={actions.retry} />
                ))}
                {doing.map((id) => (
                  <HomePostRow
                    key={id}
                    projectId={projectId}
                    projectMissing={projectMissing}
                    postId={id}
                    memberById={memberById}
                    t={t}
                  />
                ))}
              </PostGroup>
            )}

            {news.length > 0 && (
              <PostGroup
                title={t.home.news}
                count={news.length}
                tone="news"
                more={
                  hiddenNews > 0 ? (
                    <Button onClick={() => setShowAllNews(true)}>{t.home.more(hiddenNews)}</Button>
                  ) : null
                }
              >
                {visibleNews.map((id) => (
                  <HomePostRow
                    key={id}
                    projectId={projectId}
                    projectMissing={projectMissing}
                    postId={id}
                    memberById={memberById}
                    t={t}
                  />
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
                  <HomePostRow
                    key={id}
                    projectId={projectId}
                    projectMissing={projectMissing}
                    postId={id}
                    memberById={memberById}
                    t={t}
                  />
                ))}
              </PostGroup>
            )}
          </>
        )}
      </HomeColumn>
    </Page>
  );
}
