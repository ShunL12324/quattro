// Data hooks and actions for pages (`app/src/pages/`). Pages subscribe per row and never touch
// WebSocket, fetch, or storage directly.
import {
  type About,
  type Comment,
  type Did,
  type EngineInfo,
  type File as ContractFile,
  type FindResult,
  type Id,
  type Member,
  type Ms,
  type Origin,
  type Post,
  type Project,
  type Question,
  type Rev,
  type Session,
  type WeChat,
  type WeChatAct,
  type Work,
} from "@quattro/contract";
import { type Face, type Form, forms, type Light } from "@quattro/kit";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  type ChangeList,
  type ChangeSide,
  ChangesRefusedError,
  type ChangesTarget,
  type FilePatch,
} from "./changes.ts";
import {
  Connection,
  type CoreTarget,
  defaultPickFolder,
  defaultResolveTarget,
  isWindowActive,
  MAX_UPLOAD_BYTES,
  RefusedError,
  type SaveMemberInput,
} from "./connection.ts";
import { clipboardFiles, isImageName, openComputerFile, pathsText } from "./files.ts";
import {
  type CommentIndex,
  type ConnectionSnapshot,
  type HomeGroups,
  type PendingComment,
  type PendingPost,
  type PostGroups,
  Store,
} from "./store.ts";
import { type Text, useText } from "./text.ts";

export {
  type ChangedFile,
  type ChangeKind,
  type ChangeList,
  type ChangeSide,
  ChangesRefusedError,
  type ChangesTarget,
  type ChangeType,
  type FilePatch,
} from "./changes.ts";
export { type CoreTarget, RefusedError, type SaveMemberInput } from "./connection.ts";
export { clearDraft, postDraftKey, readDraft, replyDraftKey, startDraftKey, useDraft, writeDraft } from "./drafts.ts";
export {
  appendFilesToBody,
  clipboardFiles,
  closeImage,
  formatFileMarkdown,
  getOpenImage,
  isImageName,
  MAX_FILE_BYTES,
  openComputerFile,
  type OpenImage,
  openImage,
  parseQuattroFileUrl,
  pathsText,
  useOpenImage,
} from "./files.ts";
export {
  formatRoute,
  getEntryKey,
  getJumpSeq,
  getNavKind,
  getOpenWorks,
  getSavedScroll,
  goBack,
  goForward,
  leavePost,
  navigate,
  type NavKind,
  openMembers,
  openPost,
  openProject,
  openSettings,
  type OpenWorksUpdater,
  parseRoute,
  type Route,
  saveCurrentScroll,
  setOpenWorks,
  useEntryKey,
  useJumpSeq,
  useOpenWorks,
  useRoute,
} from "./route.ts";
export {
  type CommentIndex,
  type ConnectionSnapshot,
  type ConnectionState,
  type HomeGroups,
  type PendingComment,
  type PendingError,
  type PendingPost,
  type PostGroups,
  type PostSyncEvent,
  Store,
} from "./store.ts";
export { getText, type Locale, type Text, useText } from "./text.ts";

export interface AppActions {
  createProject: (path: string) => Promise<Did>;
  moveProject: (project: Id, path: string) => Promise<Did>;
  removeProject: (project: Id, stop: boolean) => Promise<Did>;
  createPost: (project: Id, body: string, origin?: Origin | null) => Promise<Did | null>;
  split: (project: Id, body: string, origin: Origin) => Promise<Did>;
  join: (post: Id, into: Id) => Promise<Did>;
  answer: (question: Id, option: number | null, body?: string | null) => Promise<Did>;
  stop: (post: Id, work?: Id | null) => Promise<Did>;
  resume: (post: Id, work?: Id | null) => Promise<Did>;
  ticked: (post: Id) => Promise<Did>;
  seen: (post: Id) => Promise<void>;
  find: (project: Id, query: string, signal?: AbortSignal, section?: string | null) => Promise<FindResult>;
  saveMember: (input: SaveMemberInput) => Promise<Did>;
  leaveMember: (member: Id) => Promise<Did>;
  getEngines: (signal?: AbortSignal) => Promise<EngineInfo[]>;
  getWeChat: (signal?: AbortSignal) => Promise<WeChat | null>;
  setWeChat: (act: WeChatAct) => Promise<WeChat>;
  getChanges: (target: ChangesTarget, signal?: AbortSignal) => Promise<ChangeList>;
  getChangeFile: (target: ChangesTarget, path: string, signal?: AbortSignal) => Promise<FilePatch>;
  getChangeImage: (target: ChangesTarget, path: string, side: ChangeSide, signal?: AbortSignal) => Promise<Blob | null>;
  uploadFile: (file: Blob, name: string) => Promise<ContractFile>;
  openFile: (fileId: Id, name: string) => Promise<void>;
  say: (post: Id, parent: Id | null, body: string) => Promise<Did | null>;
  retry: (key: string) => void;
  dismissFailed: (key: string) => void;
  reconnect: () => void;
  stopCore: () => Promise<void>;
  pickFolder: () => Promise<string | null>;
}

export interface Runtime {
  store: Store;
  connection: Connection;
  pickFolder: () => Promise<string | null>;
}

let defaultRuntime: Runtime | null = null;

export function getDefaultRuntime(): Runtime {
  if (!defaultRuntime) {
    const store = new Store();
    const connection = new Connection(store, { resolveTarget: defaultResolveTarget });
    defaultRuntime = { store, connection, pickFolder: defaultPickFolder };
  }
  return defaultRuntime;
}

const RuntimeContext = createContext<Runtime | null>(null);

export function RuntimeProvider({ runtime, children }: { runtime: Runtime; children: ReactNode }) {
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

function useRuntime(): Runtime {
  return useContext(RuntimeContext) ?? getDefaultRuntime();
}

// ---------------------------------------------------------------- projects & members

export function useProjectIds(): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeTable("projects", cb), [store]),
    () => store.getProjectIds(),
    () => store.getProjectIds(),
  );
}

export function useSyncRev(): Rev | null {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeTable("sync", cb), [store]),
    () => store.getSyncRev(),
    () => store.getSyncRev(),
  );
}

export function useProject(id: Id | null): Project | undefined {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (id === null ? () => {} : store.subscribeRow("project", id, cb)), [store, id]),
    () => store.getProject(id),
    () => store.getProject(id),
  );
}

export function useMember(id: Id | null): Member | undefined {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (id === null ? () => {} : store.subscribeRow("member", id, cb)), [store, id]),
    () => store.getMember(id),
    () => store.getMember(id),
  );
}

export function useProjectMembers(projectId: Id | null): readonly Member[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (projectId === null ? () => {} : store.subscribeTable(`members:${projectId}`, cb)),
      [store, projectId],
    ),
    () => store.getProjectMembers(projectId),
    () => store.getProjectMembers(projectId),
  );
}

/** Map of `memberId -> posts they are currently working on` in `projectId`. */
export function useWorkingPosts(projectId: Id | null): ReadonlyMap<Id, readonly Post[]> {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (projectId === null ? () => {} : store.subscribeTable(`workingPosts:${projectId}`, cb)),
      [store, projectId],
    ),
    () => store.getWorkingPosts(projectId),
    () => store.getWorkingPosts(projectId),
  );
}

/** Available engines and models (`GET /engines`); fetched on mount, reconnect, and window focus. */
export function useEngines(): readonly EngineInfo[] | null {
  const { connection } = useRuntime();
  const connState = useConnection().state;
  const [engines, setEngines] = useState<readonly EngineInfo[] | null>(null);

  useEffect(() => {
    if (connState !== "live") return;
    let active = true;
    let controller: AbortController | null = null;

    const load = () => {
      controller?.abort();
      controller = new AbortController();
      void connection
        .getEngines(controller.signal)
        .then((list) => {
          if (active) setEngines(list);
        })
        .catch(() => {
          // aborted or transient network error
        });
    };

    load();
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener("focus", onFocus);
    };
  }, [connection, connState]);

  return engines;
}

/** How many members work now, in all projects. */
export function useWorkingCount(): number {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeTable("working", cb), [store]),
    () => store.getWorkingCount(),
    () => store.getWorkingCount(),
  );
}

/** The core itself (`GET /about`), asked again with every new connection. */
export function useAbout(): About | null {
  const { connection } = useRuntime();
  const connState = useConnection().state;
  const [about, setAbout] = useState<About | null>(null);

  useEffect(() => {
    if (connState !== "live") return;
    const controller = new AbortController();
    void connection
      .getAbout(controller.signal)
      .then(setAbout)
      .catch(() => {
        // aborted or transient network error
      });
    return () => controller.abort();
  }, [connection, connState]);

  return about;
}

// ---------------------------------------------------------------- posts, splits & joins

export function useProjectPostIds(projectId: Id | null): Readonly<{ doing: readonly Id[]; done: readonly Id[] }> {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (projectId === null ? () => {} : store.subscribeTable(`posts:${projectId}`, cb)),
      [store, projectId],
    ),
    () => store.getProjectPostIds(projectId),
    () => store.getProjectPostIds(projectId),
  );
}

/** Step 3 Home groups: `asking` (`asking` | `halted`), `doing`, and `done`. */
export function useProjectPostGroups(projectId: Id | null): PostGroups {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (projectId === null ? () => {} : store.subscribeTable(`posts:${projectId}`, cb)),
      [store, projectId],
    ),
    () => store.getProjectPostGroups(projectId),
    () => store.getProjectPostGroups(projectId),
  );
}

export function useHomeGroups(projectId: Id | null): HomeGroups {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (projectId === null ? () => {} : store.subscribeTable(`posts:${projectId}`, cb)),
      [store, projectId],
    ),
    () => store.getHomeGroups(projectId),
    () => store.getHomeGroups(projectId),
  );
}

/** Map of `post.id -> post.section` in `projectId`, updating whenever project posts change. */
export function useProjectPostSections(projectId: Id | null): ReadonlyMap<Id, string | null> {
  const { store } = useRuntime();
  const groups = useHomeGroups(projectId);
  return useMemo(() => {
    const map = new Map<Id, string | null>();
    for (const ids of Object.values(groups)) {
      for (const id of ids) map.set(id, store.getPost(id)?.section ?? null);
    }
    return map;
  }, [groups, store]);
}

/** Solved posts in `projectId` that still leave a step for the boss (`todo !== null`). */
export function useProjectTodoIds(projectId: Id | null): ReadonlySet<Id> {
  const { store } = useRuntime();
  const groups = useHomeGroups(projectId);
  return useMemo(() => {
    const set = new Set<Id>();
    for (const ids of Object.values(groups)) {
      for (const id of ids) {
        const post = store.getPost(id);
        if (post?.state === "done" && post.todo) set.add(id);
      }
    }
    return set;
  }, [groups, store]);
}

/** Map of `post.n -> post.title` in `projectId` (for `#12` link tooltips). */
export function useProjectPostTitles(projectId: Id | null): ReadonlyMap<number, string> {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (projectId === null ? () => {} : store.subscribeTable(`postTitles:${projectId}`, cb)),
      [store, projectId],
    ),
    () => store.getProjectPostTitles(projectId),
    () => store.getProjectPostTitles(projectId),
  );
}

export function useProjectRail(projectId: Id) {
  const { store } = useRuntime();
  const { asking, done } = useProjectPostGroups(projectId);
  const working = useWorkingPosts(projectId).size > 0;
  const newResult = done.some((id) => {
    const post = store.getPost(id);
    return post?.news && post.result !== null;
  });
  return { waiting: asking.length, newResult, working };
}

export function usePendingPosts(projectId: Id | null): readonly PendingPost[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (projectId === null ? () => {} : store.subscribeTable(`pendingPosts:${projectId}`, cb)),
      [store, projectId],
    ),
    () => store.getPendingPosts(projectId),
    () => store.getPendingPosts(projectId),
  );
}

export function usePost(id: Id | null): Post | undefined {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (id === null ? () => {} : store.subscribeRow("post", id, cb)), [store, id]),
    () => store.getPost(id),
    () => store.getPost(id),
  );
}

export function usePostByNumber(projectId: Id | null, n: number | null): Post | undefined {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (projectId === null ? () => {} : store.subscribeTable(`posts:${projectId}`, cb)),
      [store, projectId],
    ),
    () => store.getPostByNumber(projectId, n),
    () => store.getPostByNumber(projectId, n),
  );
}

/** Posts split off from `commentId`, in id order. */
export function useSplitFromComment(commentId: Id | null): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (commentId === null ? () => {} : store.subscribeTable(`splits:comment:${commentId}`, cb)),
      [store, commentId],
    ),
    () => store.getSplitsFromComment(commentId),
    () => store.getSplitsFromComment(commentId),
  );
}

/** Posts split off from `postId` (from the post itself or any of its comments), in id order. */
export function useSplitFromPost(postId: Id | null): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (postId === null ? () => {} : store.subscribeTable(`splits:post:${postId}`, cb)),
      [store, postId],
    ),
    () => store.getSplitsFromPost(postId),
    () => store.getSplitsFromPost(postId),
  );
}

/** Posts that were joined into `postId`, in id order. */
export function useJoinedIntoPost(postId: Id | null): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (postId === null ? () => {} : store.subscribeTable(`joined:post:${postId}`, cb)),
      [store, postId],
    ),
    () => store.getJoinedIntoPost(postId),
    () => store.getJoinedIntoPost(postId),
  );
}

/** So long without the window, the boss was away: what came meanwhile is told as if they opened the post again. */
const AWAY_MS = 10 * 60_000;

/**
 * Sends `seen` when `postId` is on screen and the window has focus — once on opening, again when
 * something new comes there, when focus returns, and on leaving, for what came while the boss watched.
 * Returns the `seen_at` the post had when opened
 * (`undefined` while loading, `null` if never seen before) and keeps it steady until the post is left, or the boss
 * comes back to something new: the window was hidden, however briefly, or was without focus for `AWAY_MS`. Both
 * take the same `seen_at`, so a return that is both is told once.
 */
export function useOpenedSeenAt(postId: Id | null): Ms | null | undefined {
  const { connection, store } = useRuntime();
  const post = usePost(postId);
  const connState = useConnection().state;

  const [latched, setLatched] = useState<{ postId: Id; seenAt: Ms | null } | null>(null);
  const openedSeenAt =
    postId === null
      ? undefined
      : latched && latched.postId === postId
        ? latched.seenAt
        : post
          ? post.seen_at
          : undefined;

  if (postId !== null && post && (!latched || latched.postId !== postId)) {
    setLatched({ postId, seenAt: post.seen_at });
  } else if (postId === null && latched !== null) {
    setLatched(null);
  }

  const sentOpenForRef = useRef<Id | null>(null);
  const sentNewsRevRef = useRef<number>(-1);

  const leftWindowRef = useRef<number | null>(null);
  useEffect(() => {
    const look = () => {
      if (!isWindowActive()) leftWindowRef.current ??= Date.now();
    };
    look();
    window.addEventListener("blur", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("blur", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);

  // The post's row as it was when the boss was last known to look at it.
  const seenAt = post?.seen_at;
  const lookedRevRef = useRef<number>(-1);
  useEffect(() => {
    lookedRevRef.current = store.getPost(postId)?.rev ?? -1;
  }, [postId, seenAt, store]);

  useEffect(() => {
    sentOpenForRef.current = null;
    sentNewsRevRef.current = -1;
    return () => {
      const left = store.getPost(postId);
      if (!left || sentOpenForRef.current !== left.id || left.rev === lookedRevRef.current) return;
      if (isWindowActive()) void connection.seen(left.id);
    };
  }, [connection, postId, store]);

  useEffect(() => {
    if (postId === null || !post || connState !== "live") return;

    const isNew = post.news || post.fresh > 0;
    const sendIfNeeded = () => {
      if (!isWindowActive()) return;
      const left = leftWindowRef.current;
      leftWindowRef.current = null;
      if (sentOpenForRef.current !== post.id) {
        sentOpenForRef.current = post.id;
        lookedRevRef.current = post.rev;
        if (isNew) sentNewsRevRef.current = post.rev;
        void connection.seen(post.id);
        return;
      }
      if (isNew && sentNewsRevRef.current !== post.rev) {
        sentNewsRevRef.current = post.rev;
        lookedRevRef.current = post.rev;
        if (left !== null && Date.now() - left >= AWAY_MS) setLatched({ postId: post.id, seenAt: post.seen_at });
        void connection.seen(post.id);
      }
    };

    const onVisibility = () => {
      if (isNew && document.visibilityState === "visible") setLatched({ postId: post.id, seenAt: post.seen_at });
      sendIfNeeded();
    };

    sendIfNeeded();
    window.addEventListener("focus", sendIfNeeded);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", sendIfNeeded);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [connection, connState, post, postId]);

  return openedSeenAt;
}

/**
 * The time the boss was away from the post when they opened it: after `from` (`null`: never here before), up to
 * `to`, when the core heard that they looked (`null`: it has not yet). By the core's clock both, as the rows are.
 */
export function useAway(postId: Id | null, openedSeenAt: Ms | null | undefined): { from: Ms | null; to: Ms | null } {
  const seenAt = usePost(postId)?.seen_at ?? null;
  const [back, setBack] = useState<{ postId: Id; from: Ms | null; at: Ms } | null>(null);
  const at = back !== null && back.postId === postId && back.from === openedSeenAt ? back.at : null;
  if (at === null && postId !== null && openedSeenAt !== undefined && seenAt !== null && seenAt !== openedSeenAt) {
    setBack({ postId, from: openedSeenAt, at: seenAt });
  }
  const from = openedSeenAt ?? null;
  return useMemo(() => ({ from, to: at }), [from, at]);
}

// ---------------------------------------------------------------- comments, pieces of work, questions & sessions

export function usePostCommentIds(postId: Id | null): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (postId === null ? () => {} : store.subscribeTable(`comments:${postId}`, cb)), [store, postId]),
    () => store.getPostCommentIds(postId),
    () => store.getPostCommentIds(postId),
  );
}

export function usePostCommentIndex(postId: Id | null): CommentIndex {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (postId === null ? () => {} : store.subscribeTable(`comments:${postId}`, cb)), [store, postId]),
    () => store.getPostCommentIndex(postId),
    () => store.getPostCommentIndex(postId),
  );
}

export function useChildCommentIds(postId: Id | null, parentId: Id | null): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (postId === null ? () => {} : store.subscribeTable(`children:${postId}:${parentId ?? "root"}`, cb)),
      [store, postId, parentId],
    ),
    () => store.getChildCommentIds(postId, parentId),
    () => store.getChildCommentIds(postId, parentId),
  );
}

export function useComment(id: Id): Comment | undefined {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeRow("comment", id, cb), [store, id]),
    () => store.getComment(id),
    () => store.getComment(id),
  );
}

export function usePendingComments(postId: Id | null): readonly PendingComment[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (postId === null ? () => {} : store.subscribeTable(`pendingComments:${postId}`, cb)),
      [store, postId],
    ),
    () => store.getPendingComments(postId),
    () => store.getPendingComments(postId),
  );
}

export function usePostWorkIds(postId: Id | null): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (postId === null ? () => {} : store.subscribeTable(`works:${postId}`, cb)), [store, postId]),
    () => store.getPostWorkIds(postId),
    () => store.getPostWorkIds(postId),
  );
}

/** The piece of work that the comment `id` is; `undefined`: an ordinary comment. */
export function useWork(id: Id): Work | undefined {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeRow("work", id, cb), [store, id]),
    () => store.getWork(id),
    () => store.getWork(id),
  );
}

export function usePostQuestionIds(postId: Id | null): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (postId === null ? () => {} : store.subscribeTable(`questions:${postId}`, cb)),
      [store, postId],
    ),
    () => store.getPostQuestionIds(postId),
    () => store.getPostQuestionIds(postId),
  );
}

export function usePostQuestions(postId: Id | null): readonly Question[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback(
      (cb) => (postId === null ? () => {} : store.subscribeTable(`questions:${postId}`, cb)),
      [store, postId],
    ),
    () => store.getPostQuestions(postId),
    () => store.getPostQuestions(postId),
  );
}

/** The question that the comment `id` is; `undefined`: an ordinary comment. */
export function useQuestion(id: Id): Question | undefined {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeRow("question", id, cb), [store, id]),
    () => store.getQuestion(id),
    () => store.getQuestion(id),
  );
}

export function usePostSessionIds(postId: Id | null): readonly Id[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (postId === null ? () => {} : store.subscribeTable(`sessions:${postId}`, cb)), [store, postId]),
    () => store.getPostSessionIds(postId),
    () => store.getPostSessionIds(postId),
  );
}

export function useSession(id: Id): Session | undefined {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeRow("session", id, cb), [store, id]),
    () => store.getSession(id),
    () => store.getSession(id),
  );
}

/** The post's comments, whole; for one, use `useComment`. */
export function usePostComments(postId: Id | null): readonly Comment[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (postId === null ? () => {} : store.subscribeTable(`comments:${postId}`, cb)), [store, postId]),
    () => store.getPostComments(postId),
    () => store.getPostComments(postId),
  );
}

/** The post's pieces of work as they stand; for one, use `useWork`. */
export function usePostWorks(postId: Id | null): readonly Work[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (postId === null ? () => {} : store.subscribeTable(`workRows:${postId}`, cb)), [store, postId]),
    () => store.getPostWorks(postId),
    () => store.getPostWorks(postId),
  );
}

/** The post's sessions as they stand; for one, use `useSession`. */
export function usePostSessions(postId: Id | null): readonly Session[] {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (postId === null ? () => {} : store.subscribeTable(`sessions:${postId}`, cb)), [store, postId]),
    () => store.getPostSessions(postId),
    () => store.getPostSessions(postId),
  );
}

export function useNow(sessionId: Id | null): string | null {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (sessionId === null ? () => {} : store.subscribeNow(sessionId, cb)), [store, sessionId]),
    () => store.getNow(sessionId),
    () => store.getNow(sessionId),
  );
}

// ---------------------------------------------------------------- files & attachments

export function useCoreTarget(): CoreTarget | null {
  const { connection } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => connection.subscribeTarget(cb), [connection]),
    () => connection.getTarget(),
    () => connection.getTarget(),
  );
}

/** Browser-loadable URL for `quattro:file/<fileId>`, reactive to core reconnects. */
export function useFileUrl(fileId: Id | null): string | null {
  const target = useCoreTarget();
  if (fileId === null || !target) return null;
  return `${target.url.replace(/\/+$/, "")}/file/${fileId}?token=${encodeURIComponent(target.token)}`;
}

export type FileSource = "paste" | "drop" | "tool";

export interface WriterFileItem {
  id: string;
  name: string;
  src?: string;
  onRemove: () => void;
  removeLabel?: string;
}

interface StagedAttachment {
  localId: string;
  fileId: Id | null;
  name: string;
  src?: string;
  uploading: boolean;
}

let nextAttachmentSeq = 1;

/**
 * Manages pasted/dropped/picked files for a `Writer`:
 * - On `"paste"`, checks `clipboardFiles()` first; if the clipboard holds file/folder paths from
 *   Explorer or Finder, inserts their paths via `onInsertPaths` instead of uploading copies.
 * - Otherwise uploads each file with `POST /file` (up to 100 MB) and exposes `files` matching
 *   `Writer`'s `files` prop, readonly `uploaded`, and `clear()` (called only after send succeeds
 *   so attachments stay intact on refusal).
 */
export function useAttachments(
  onInsertPaths: (text: string) => void,
  readClipboardFiles: () => Promise<string[]> = clipboardFiles,
) {
  const { connection } = useRuntime();
  const t = useText();
  const [items, setItems] = useState<StagedAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const itemsRef = useRef(items);
  const insertRef = useRef(onInsertPaths);
  const mountedRef = useRef(true);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    insertRef.current = onInsertPaths;
  }, [onInsertPaths]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const item of itemsRef.current) {
        if (item.src?.startsWith("blob:")) URL.revokeObjectURL(item.src);
      }
    };
  }, []);

  const remove = useCallback((localId: string) => {
    setItems((prev) => {
      const target = prev.find((i) => i.localId === localId);
      if (target?.src?.startsWith("blob:")) URL.revokeObjectURL(target.src);
      return prev.filter((i) => i.localId !== localId);
    });
  }, []);

  const uploadBatch = useCallback(
    async (list: File[]) => {
      for (const file of list) {
        if (!mountedRef.current) return;
        const name = file.name || (file.type.startsWith("image/") ? "image.png" : "file");
        if (file.size > MAX_UPLOAD_BYTES) {
          setError(t.post.fileTooLarge);
          continue;
        }
        const localId = `f-${nextAttachmentSeq++}`;
        const isImg = file.type.startsWith("image/") || isImageName(name);
        const src = isImg && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : undefined;
        setItems((prev) => [...prev, { localId, fileId: null, name, src, uploading: true }]);
        setError(null);
        try {
          const uploaded = await connection.uploadFile(file, name);
          if (!mountedRef.current) {
            if (src?.startsWith("blob:")) URL.revokeObjectURL(src);
            return;
          }
          setItems((prev) =>
            prev.map((i) =>
              i.localId === localId ? { ...i, fileId: uploaded.id, name: uploaded.name, uploading: false } : i,
            ),
          );
        } catch {
          if (!mountedRef.current) {
            if (src?.startsWith("blob:")) URL.revokeObjectURL(src);
            return;
          }
          setError(t.post.uploadFailed);
          remove(localId);
        }
      }
    },
    [connection, remove, t.post.fileTooLarge, t.post.uploadFailed],
  );

  const onFiles = useCallback(
    (incoming: File[], from: FileSource) => {
      if (from === "paste") {
        void readClipboardFiles().then((paths) => {
          if (paths.length > 0) {
            insertRef.current(pathsText(paths));
            return;
          }
          if (incoming.length > 0) void uploadBatch(incoming);
        });
        return;
      }
      if (incoming.length > 0) void uploadBatch(incoming);
    },
    [readClipboardFiles, uploadBatch],
  );

  const clear = useCallback(() => {
    for (const item of itemsRef.current) {
      if (item.src?.startsWith("blob:")) URL.revokeObjectURL(item.src);
    }
    setItems([]);
    setError(null);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const uploaded: ReadonlyArray<{ readonly id: Id; readonly name: string }> = useMemo(
    () => items.filter((i) => i.fileId !== null).map((i) => ({ id: i.fileId!, name: i.name })),
    [items],
  );

  const files: WriterFileItem[] = useMemo(
    () =>
      items.map((item) => ({
        id: item.localId,
        name: item.uploading ? `${item.name} (${t.post.uploading})` : item.name,
        src: item.src,
        onRemove: () => remove(item.localId),
        removeLabel: t.post.removeLabel,
      })),
    [items, remove, t.post.removeLabel, t.post.uploading],
  );

  const uploading = items.some((i) => i.uploading);
  const hasFiles = uploaded.length > 0;

  return { files, uploaded, onFiles, uploading, hasFiles, error, clearError, clear };
}

// ---------------------------------------------------------------- connection & actions

export function useConnection(): ConnectionSnapshot {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeStatus(cb), [store]),
    () => store.getConnection(),
    () => store.getConnection(),
  );
}

/** Keeps the live `/live` watch aligned with the currently open post. */
export function useWatchPost(postId: Id | null): void {
  const { connection } = useRuntime();
  useEffect(() => {
    connection.watchPost(postId);
  }, [connection, postId]);
  useEffect(() => {
    return () => connection.watchPost(null);
  }, [connection]);
}

export function useActions(): AppActions {
  const { connection, pickFolder } = useRuntime();
  return useMemo<AppActions>(
    () => ({
      createProject: (path) => connection.createProject(path),
      moveProject: (project, path) => connection.moveProject(project, path),
      removeProject: (project, stop) => connection.removeProject(project, stop),
      createPost: (project, body, origin) => connection.createPost(project, body, origin),
      split: (project, body, origin) => connection.split(project, body, origin),
      join: (post, into) => connection.join(post, into),
      answer: (question, option, body) => connection.answer(question, option, body),
      stop: (post, work) => connection.stopPost(post, work),
      resume: (post, work) => connection.resume(post, work),
      ticked: (post) => connection.ticked(post),
      seen: (post) => connection.seen(post),
      find: (project, query, signal, section) => connection.find(project, query, signal, section),
      saveMember: (input) => connection.saveMember(input),
      leaveMember: (member) => connection.leaveMember(member),
      getEngines: (signal) => connection.getEngines(signal),
      getWeChat: (signal) => connection.getWeChat(signal),
      setWeChat: (act) => connection.setWeChat(act),
      getChanges: (target, signal) => connection.getChanges(target, signal),
      getChangeFile: (target, path, signal) => connection.getChangeFile(target, path, signal),
      getChangeImage: (target, path, side, signal) => connection.getChangeImage(target, path, side, signal),
      uploadFile: (file, name) => connection.uploadFile(file, name),
      openFile: (fileId, name) => openComputerFile(fileId, name, connection.getFileUrl(fileId)),
      say: (post, parent, body) => connection.say(post, parent, body),
      retry: (key) => connection.retry(key),
      dismissFailed: (key) => connection.dismissFailed(key),
      reconnect: () => connection.reconnectNow(),
      stopCore: () => connection.stopCore(),
      pickFolder,
    }),
    [connection, pickFolder],
  );
}

/** Why something was not done, in words: it was refused, or it never came to the core. */
export function whyNot(err: unknown, t: Text): string {
  if (err instanceof ChangesRefusedError) return t.refusal[err.code];
  return err instanceof RefusedError ? t.refusal[err.code] : t.unreachable;
}

/** Why moving a project folder was refused: the core explains the reason in `message`. */
export function moveWhyNot(err: unknown, t: Text): string {
  if (err instanceof RefusedError) return t.folder.refused(err.message.trim()) || t.refusal[err.code];
  return t.unreachable;
}

/** Reads the leading member count from a remove-project conflict message (e.g. `2 members working or queued`). */
export function parseRemoveConflictCount(message: string): number | null {
  const m = /^\s*(\d+)\b/.exec(message);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// ---------------------------------------------------------------- face helpers

const FORM_SET: ReadonlySet<string> = new Set(forms);

export function asForm(form: string | undefined): Form {
  return form && FORM_SET.has(form) ? (form as Form) : "coil";
}

export function bossFace(t: Text, light: Light = "done"): Face {
  return { name: t.boss, form: "wheel", light };
}

export function memberFace(member: Member | undefined, light: Light, fallbackName = "?"): Face {
  return {
    name: member?.name ?? fallbackName,
    form: asForm(member?.form),
    light,
  };
}
