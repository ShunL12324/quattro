// Data hooks and actions for pages (`app/src/pages/`). Pages subscribe per row and never touch
// WebSocket, fetch, or storage directly.
import {
  type Comment,
  type Did,
  type Id,
  type Member,
  type Post,
  type Project,
  type Question,
  type Session,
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
  useSyncExternalStore,
} from "react";

import { Connection, defaultPickFolder, defaultResolveTarget } from "./connection.ts";
import { type CommentIndex, type ConnectionSnapshot, type PendingComment, type PendingPost, Store } from "./store.ts";
import { type Text } from "./text.ts";

export { clearDraft, postDraftKey, readDraft, replyDraftKey, startDraftKey, useDraft, writeDraft } from "./drafts.ts";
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
  openPost,
  openProject,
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
  type PendingComment,
  type PendingError,
  type PendingPost,
  Store,
} from "./store.ts";
export { getText, type Locale, type Text, useText } from "./text.ts";

export interface AppActions {
  createProject: (path: string) => Promise<Did>;
  createPost: (project: Id, body: string) => Promise<Did | null>;
  say: (post: Id, parent: Id | null, body: string) => Promise<Did | null>;
  retry: (key: string) => void;
  dismissFailed: (key: string) => void;
  reconnect: () => void;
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

// ---------------------------------------------------------------- posts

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

// ---------------------------------------------------------------- comments, pieces of work & sessions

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

/** The question to the boss that the comment `id` is; `undefined`: an ordinary comment. */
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

export function useNow(sessionId: Id | null): string | null {
  const { store } = useRuntime();
  return useSyncExternalStore(
    useCallback((cb) => (sessionId === null ? () => {} : store.subscribeNow(sessionId, cb)), [store, sessionId]),
    () => store.getNow(sessionId),
    () => store.getNow(sessionId),
  );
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
}

export function useActions(): AppActions {
  const { connection, pickFolder } = useRuntime();
  return useMemo<AppActions>(
    () => ({
      createProject: (path) => connection.createProject(path),
      createPost: (project, body) => connection.createPost(project, body),
      say: (post, parent, body) => connection.say(post, parent, body),
      retry: (key) => connection.retry(key),
      dismissFailed: (key) => connection.dismissFailed(key),
      reconnect: () => connection.reconnectNow(),
      pickFolder,
    }),
    [connection, pickFolder],
  );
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
