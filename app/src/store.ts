// Reactive row store: one Map per contract table. Components subscribe to individual rows (by id)
// or cached index slices so a single comment or live status change only re-renders what changed.
import {
  type Comment,
  type Id,
  type Member,
  type Ms,
  type Now,
  type Post,
  type Project,
  type Question,
  type Refusal,
  type Rev,
  type Session,
  type Sync,
  type Work,
} from "@quattro/contract";

/** `stopping`, `stopped`: the boss ended the core; only the boss, or opening the app again, starts one. */
export type ConnectionState = "connecting" | "live" | "reconnecting" | "offline" | "stopping" | "stopped";

export interface ConnectionSnapshot {
  state: ConnectionState;
  /** Non-null after 2s offline or when core fails to start; shown as a single top notice. */
  showReconnecting: boolean;
  bootError: string | null;
}

export interface PendingError {
  code: Refusal;
  message: string;
}

export interface PendingPost {
  key: string;
  project: Id;
  body: string;
  created_at: Ms;
  error: PendingError | null;
}

export interface PendingComment {
  key: string;
  post: Id;
  parent: Id | null;
  body: string;
  created_at: Ms;
  error: PendingError | null;
}

export interface CommentIndex {
  readonly ids: readonly Id[];
  readonly parentOf: ReadonlyMap<Id, Id | null>;
  readonly childrenByParent: ReadonlyMap<Id | null, readonly Id[]>;
  readonly latestByAuthor: ReadonlyMap<Id, Id>;
  /** Comments written by the boss (`author === null`), in id order. */
  readonly bossCommentIds: readonly Id[];
  /** Latest non-boss comment timestamp (`created_at`) inside each top-level root subtree (for `Work.fresh`). */
  readonly latestMemberAtByRoot: ReadonlyMap<Id, Ms>;
}

export type PostGroups = Readonly<{ asking: readonly Id[]; doing: readonly Id[]; done: readonly Id[] }>;

/** Home's groups: each post is in one of them. `news`: something new came in it, whatever its state. */
export type HomeGroups = PostGroups & Readonly<{ news: readonly Id[] }>;

export interface PostSyncEvent {
  readonly reset: boolean;
  readonly changes: ReadonlyArray<{ readonly prev: Post | undefined; readonly next: Post }>;
}

export type TableName = "project" | "member" | "post" | "comment" | "work" | "question" | "session";

type Listener = () => void;

const EMPTY_IDS: readonly Id[] = Object.freeze([]);
const EMPTY_MEMBERS: readonly Member[] = Object.freeze([]);
const EMPTY_QUESTIONS: readonly Question[] = Object.freeze([]);
const EMPTY_COMMENTS: readonly Comment[] = Object.freeze([]);
const EMPTY_WORKS: readonly Work[] = Object.freeze([]);
const EMPTY_SESSIONS: readonly Session[] = Object.freeze([]);
const EMPTY_LEGACY_POST_GROUPS: Readonly<{ doing: readonly Id[]; done: readonly Id[] }> = Object.freeze({
  doing: EMPTY_IDS,
  done: EMPTY_IDS,
});
const EMPTY_POST_GROUPS: PostGroups = Object.freeze({
  asking: EMPTY_IDS,
  doing: EMPTY_IDS,
  done: EMPTY_IDS,
});
const EMPTY_HOME_GROUPS: HomeGroups = Object.freeze({ ...EMPTY_POST_GROUPS, news: EMPTY_IDS });
const EMPTY_WORKING_POSTS: ReadonlyMap<Id, readonly Post[]> = new Map();
const EMPTY_POST_TITLES: ReadonlyMap<number, string> = new Map();
const EMPTY_PENDING_POSTS: readonly PendingPost[] = Object.freeze([]);
const EMPTY_PENDING_COMMENTS: readonly PendingComment[] = Object.freeze([]);
const EMPTY_COMMENT_INDEX: CommentIndex = Object.freeze({
  ids: EMPTY_IDS,
  parentOf: new Map<Id, Id | null>(),
  childrenByParent: new Map<Id | null, readonly Id[]>(),
  latestByAuthor: new Map<Id, Id>(),
  bossCommentIds: EMPTY_IDS,
  latestMemberAtByRoot: new Map<Id, Ms>(),
});

function emit(set: Set<Listener> | undefined) {
  if (!set) return;
  for (const fn of [...set]) fn();
}

function addListener(map: Map<string, Set<Listener>>, key: string, fn: Listener): () => void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) map.delete(key);
  };
}

export class Store {
  readonly project = new Map<Id, Project>();
  readonly member = new Map<Id, Member>();
  readonly post = new Map<Id, Post>();
  readonly comment = new Map<Id, Comment>();
  readonly work = new Map<Id, Work>();
  readonly question = new Map<Id, Question>();
  readonly session = new Map<Id, Session>();
  readonly now = new Map<Id, string>();
  readonly pendingPosts = new Map<string, PendingPost>();
  readonly pendingComments = new Map<string, PendingComment>();

  private connection: ConnectionSnapshot = {
    state: "connecting",
    showReconnecting: false,
    bootError: null,
  };
  private syncRev: Rev | null = null;

  private rowListeners = new Map<string, Set<Listener>>();
  private tableListeners = new Map<string, Set<Listener>>();
  private nowListeners = new Map<string, Set<Listener>>();
  private statusListeners = new Set<Listener>();
  private postSyncListeners = new Set<(event: PostSyncEvent) => void>();

  // Cached derived snapshots so useSyncExternalStore gets stable references.
  private projectIdsCache: readonly Id[] | null = null;
  private projectMembersCache = new Map<Id, readonly Member[]>();
  private projectPostIdsCache = new Map<Id, Readonly<{ doing: readonly Id[]; done: readonly Id[] }>>();
  private projectPostGroupsCache = new Map<Id, PostGroups>();
  private homeGroupsCache = new Map<Id, HomeGroups>();
  private projectPostTitlesCache = new Map<Id, ReadonlyMap<number, string>>();
  private workingPostsCache = new Map<Id, ReadonlyMap<Id, readonly Post[]>>();
  private splitsByCommentIndex: Map<Id, readonly Id[]> | null = null;
  private splitsByPostIndex: Map<Id, readonly Id[]> | null = null;
  private joinedByPostIndex: Map<Id, readonly Id[]> | null = null;
  private postCommentIdsCache = new Map<Id, readonly Id[]>();
  private postCommentIndexCache = new Map<Id, CommentIndex>();
  private postChildrenCache = new Map<Id, Map<Id | null, readonly Id[]>>();
  private postWorkIdsCache = new Map<Id, readonly Id[]>();
  private postQuestionIdsCache = new Map<Id, readonly Id[]>();
  private postQuestionsCache = new Map<Id, readonly Question[]>();
  private postSessionIdsCache = new Map<Id, readonly Id[]>();
  private postCommentsCache = new Map<Id, readonly Comment[]>();
  private postWorksCache = new Map<Id, readonly Work[]>();
  private postSessionsCache = new Map<Id, readonly Session[]>();
  private pendingPostsCache = new Map<Id, readonly PendingPost[]>();
  private pendingCommentsCache = new Map<Id, readonly PendingComment[]>();

  // ---------------------------------------------------------------- subscriptions

  subscribeRow(table: TableName, id: Id, fn: Listener): () => void {
    return addListener(this.rowListeners, `${table}:${id}`, fn);
  }

  subscribeTable(topic: string, fn: Listener): () => void {
    return addListener(this.tableListeners, topic, fn);
  }

  subscribeNow(sessionId: Id, fn: Listener): () => void {
    return addListener(this.nowListeners, String(sessionId), fn);
  }

  subscribeStatus(fn: Listener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  subscribePostSync(fn: (event: PostSyncEvent) => void): () => void {
    this.postSyncListeners.add(fn);
    return () => this.postSyncListeners.delete(fn);
  }

  // ---------------------------------------------------------------- getters

  getProject(id: Id | null): Project | undefined {
    return id === null ? undefined : this.project.get(id);
  }

  getMember(id: Id | null): Member | undefined {
    return id === null ? undefined : this.member.get(id);
  }

  getPost(id: Id | null): Post | undefined {
    return id === null ? undefined : this.post.get(id);
  }

  getPostByNumber(projectId: Id | null, n: number | null): Post | undefined {
    if (projectId === null || n === null) return undefined;
    for (const p of this.post.values()) {
      if (p.project === projectId && p.n === n) return p;
    }
    return undefined;
  }

  getComment(id: Id): Comment | undefined {
    return this.comment.get(id);
  }

  getWork(id: Id): Work | undefined {
    return this.work.get(id);
  }

  getQuestion(id: Id): Question | undefined {
    return this.question.get(id);
  }

  getSession(id: Id): Session | undefined {
    return this.session.get(id);
  }

  getNow(sessionId: Id | null): string | null {
    return sessionId === null ? null : (this.now.get(sessionId) ?? null);
  }

  getConnection(): ConnectionSnapshot {
    return this.connection;
  }

  getSyncRev(): Rev | null {
    return this.syncRev;
  }

  getProjectIds(): readonly Id[] {
    if (!this.projectIdsCache) {
      const ids = [...this.project.keys()].sort((a, b) => a - b);
      this.projectIdsCache = ids.length ? ids : EMPTY_IDS;
    }
    return this.projectIdsCache;
  }

  getProjectMembers(projectId: Id | null): readonly Member[] {
    if (projectId === null) return EMPTY_MEMBERS;
    let cached = this.projectMembersCache.get(projectId);
    if (!cached) {
      const list = [...this.member.values()].filter((m) => m.project === projectId).sort((a, b) => a.id - b.id);
      cached = list.length ? list : EMPTY_MEMBERS;
      this.projectMembersCache.set(projectId, cached);
    }
    return cached;
  }

  getProjectPostIds(projectId: Id | null): Readonly<{ doing: readonly Id[]; done: readonly Id[] }> {
    if (projectId === null) return EMPTY_LEGACY_POST_GROUPS;
    let cached = this.projectPostIdsCache.get(projectId);
    if (!cached) {
      const posts = [...this.post.values()]
        .filter((p) => p.project === projectId)
        .sort((a, b) => b.active_at - a.active_at || b.id - a.id);
      const doing: Id[] = [];
      const done: Id[] = [];
      for (const p of posts) {
        if (p.state === "done") done.push(p.id);
        else doing.push(p.id);
      }
      cached = doing.length || done.length ? { doing, done } : EMPTY_LEGACY_POST_GROUPS;
      this.projectPostIdsCache.set(projectId, cached);
    }
    return cached;
  }

  /** Step 3 three-group split for Home: `asking` (`asking` | `halted`), `doing`, and `done`. */
  getProjectPostGroups(projectId: Id | null): PostGroups {
    if (projectId === null) return EMPTY_POST_GROUPS;
    let cached = this.projectPostGroupsCache.get(projectId);
    if (!cached) {
      const posts = [...this.post.values()]
        .filter((p) => p.project === projectId)
        .sort((a, b) => b.active_at - a.active_at || b.id - a.id);
      const asking: Id[] = [];
      const doing: Id[] = [];
      const done: Id[] = [];
      for (const p of posts) {
        if (p.state === "asking" || p.state === "halted") asking.push(p.id);
        else if (p.state === "done") done.push(p.id);
        else doing.push(p.id);
      }
      cached = asking.length || doing.length || done.length ? { asking, doing, done } : EMPTY_POST_GROUPS;
      this.projectPostGroupsCache.set(projectId, cached);
    }
    return cached;
  }

  /** Solved posts with unseen updates have their own group below what waits for the boss. */
  getHomeGroups(projectId: Id | null): HomeGroups {
    if (projectId === null) return EMPTY_HOME_GROUPS;
    let cached = this.homeGroupsCache.get(projectId);
    if (!cached) {
      const { asking, doing, done } = this.getProjectPostGroups(projectId);
      const isNew = (id: Id) => {
        const post = this.post.get(id)!;
        return post.news || post.fresh > 0;
      };
      cached = {
        asking,
        news: done.filter(isNew),
        doing,
        done: done.filter((id) => !isNew(id)),
      };
      this.homeGroupsCache.set(projectId, cached);
    }
    return cached;
  }

  /** Map of `post.n -> post.title` for `#12` link tooltips inside `projectId`. */
  getProjectPostTitles(projectId: Id | null): ReadonlyMap<number, string> {
    if (projectId === null) return EMPTY_POST_TITLES;
    let cached = this.projectPostTitlesCache.get(projectId);
    if (!cached) {
      const map = new Map<number, string>();
      for (const p of this.post.values()) {
        if (p.project === projectId) map.set(p.n, p.title);
      }
      cached = map.size ? map : EMPTY_POST_TITLES;
      this.projectPostTitlesCache.set(projectId, cached);
    }
    return cached;
  }

  /** Number of posts waiting for the boss (`asking` or `halted`) in `projectId`. */
  getProjectWaitingCount(projectId: Id | null): number {
    return this.getProjectPostGroups(projectId).asking.length;
  }

  /** Map of `memberId -> posts they are currently working on` in `projectId`. */
  getWorkingPosts(projectId: Id | null): ReadonlyMap<Id, readonly Post[]> {
    if (projectId === null) return EMPTY_WORKING_POSTS;
    const cached = this.workingPostsCache.get(projectId);
    if (cached) return cached;
    const map = new Map<Id, Post[]>();
    const posts = [...this.post.values()]
      .filter((p) => p.project === projectId && p.working.length > 0)
      .sort((a, b) => b.active_at - a.active_at || b.id - a.id);
    for (const p of posts) {
      for (const mid of p.working) {
        let list = map.get(mid);
        if (!list) {
          list = [];
          map.set(mid, list);
        }
        list.push(p);
      }
    }
    const result: ReadonlyMap<Id, readonly Post[]> = map.size ? map : EMPTY_WORKING_POSTS;
    this.workingPostsCache.set(projectId, result);
    return result;
  }

  /** How many members work now, in all projects. */
  getWorkingCount(): number {
    const ids = new Set<Id>();
    for (const p of this.post.values()) for (const id of p.working) ids.add(id);
    return ids.size;
  }

  private buildPostLinkIndexes(): {
    splitsByComment: Map<Id, readonly Id[]>;
    splitsByPost: Map<Id, readonly Id[]>;
    joinedByPost: Map<Id, readonly Id[]>;
  } {
    if (!this.splitsByCommentIndex || !this.splitsByPostIndex || !this.joinedByPostIndex) {
      const byComment = new Map<Id, Id[]>();
      const byPost = new Map<Id, Id[]>();
      const byJoined = new Map<Id, Id[]>();
      const posts = [...this.post.values()].sort((a, b) => a.id - b.id);
      for (const p of posts) {
        if (p.origin) {
          let list = byPost.get(p.origin.post);
          if (!list) byPost.set(p.origin.post, (list = []));
          list.push(p.id);
          if (p.origin.comment !== null) {
            let clist = byComment.get(p.origin.comment);
            if (!clist) byComment.set(p.origin.comment, (clist = []));
            clist.push(p.id);
          }
        }
        if (p.joined !== null) {
          let jlist = byJoined.get(p.joined);
          if (!jlist) byJoined.set(p.joined, (jlist = []));
          jlist.push(p.id);
        }
      }
      this.splitsByCommentIndex = byComment;
      this.splitsByPostIndex = byPost;
      this.joinedByPostIndex = byJoined;
    }
    return {
      splitsByComment: this.splitsByCommentIndex,
      splitsByPost: this.splitsByPostIndex,
      joinedByPost: this.joinedByPostIndex,
    };
  }

  /** Posts split off from `commentId`, in id order. */
  getSplitsFromComment(commentId: Id | null): readonly Id[] {
    if (commentId === null) return EMPTY_IDS;
    return this.buildPostLinkIndexes().splitsByComment.get(commentId) ?? EMPTY_IDS;
  }

  /** Posts split off from anywhere in `postId` (from the post itself or any of its comments), in id order. */
  getSplitsFromPost(postId: Id | null): readonly Id[] {
    if (postId === null) return EMPTY_IDS;
    return this.buildPostLinkIndexes().splitsByPost.get(postId) ?? EMPTY_IDS;
  }

  /** Posts that were joined into `postId`, in id order. */
  getJoinedIntoPost(postId: Id | null): readonly Id[] {
    if (postId === null) return EMPTY_IDS;
    return this.buildPostLinkIndexes().joinedByPost.get(postId) ?? EMPTY_IDS;
  }

  getPostCommentIds(postId: Id | null): readonly Id[] {
    if (postId === null) return EMPTY_IDS;
    let cached = this.postCommentIdsCache.get(postId);
    if (!cached) {
      const ids = [...this.comment.values()]
        .filter((c) => c.post === postId)
        .sort((a, b) => a.id - b.id)
        .map((c) => c.id);
      cached = ids.length ? ids : EMPTY_IDS;
      this.postCommentIdsCache.set(postId, cached);
    }
    return cached;
  }

  getPostCommentIndex(postId: Id | null): CommentIndex {
    if (postId === null) return EMPTY_COMMENT_INDEX;
    let cached = this.postCommentIndexCache.get(postId);
    if (!cached) {
      const list = [...this.comment.values()].filter((c) => c.post === postId).sort((a, b) => a.id - b.id);
      if (!list.length) {
        cached = EMPTY_COMMENT_INDEX;
      } else {
        const ids: Id[] = [];
        const parentOf = new Map<Id, Id | null>();
        const latestByAuthor = new Map<Id, Id>();
        const bossCommentIds: Id[] = [];
        const latestMemberAtByRoot = new Map<Id, Ms>();
        const rootOf = new Map<Id, Id>();
        const childrenByParent = this.getPostChildrenMap(postId);
        for (const c of list) {
          ids.push(c.id);
          parentOf.set(c.id, c.parent);
          if (c.author !== null) latestByAuthor.set(c.author, c.id);
          else bossCommentIds.push(c.id);
        }
        const findRoot = (id: Id): Id => {
          const cachedRoot = rootOf.get(id);
          if (cachedRoot !== undefined) return cachedRoot;
          let cur = id;
          const seen = new Set<Id>();
          while (true) {
            const p = parentOf.get(cur) ?? null;
            if (p === null || seen.has(p)) break;
            seen.add(cur);
            cur = p;
          }
          rootOf.set(id, cur);
          return cur;
        };
        for (const c of list) {
          if (c.author === null) continue;
          const root = findRoot(c.id);
          const prev = latestMemberAtByRoot.get(root);
          if (prev === undefined || c.created_at > prev) {
            latestMemberAtByRoot.set(root, c.created_at);
          }
        }
        cached = {
          ids,
          parentOf,
          childrenByParent,
          latestByAuthor,
          bossCommentIds: bossCommentIds.length ? bossCommentIds : EMPTY_IDS,
          latestMemberAtByRoot,
        };
      }
      this.postCommentIndexCache.set(postId, cached);
    }
    return cached;
  }

  private getPostChildrenMap(postId: Id): Map<Id | null, readonly Id[]> {
    let grouped = this.postChildrenCache.get(postId);
    if (!grouped) {
      const buckets = new Map<Id | null, Id[]>();
      for (const c of this.comment.values()) {
        if (c.post !== postId) continue;
        let list = buckets.get(c.parent);
        if (!list) {
          list = [];
          buckets.set(c.parent, list);
        }
        list.push(c.id);
      }
      grouped = new Map<Id | null, readonly Id[]>();
      for (const [parent, ids] of buckets) {
        ids.sort((a, b) => a - b);
        grouped.set(parent, ids);
      }
      this.postChildrenCache.set(postId, grouped);
    }
    return grouped;
  }

  getChildCommentIds(postId: Id | null, parentId: Id | null): readonly Id[] {
    if (postId === null) return EMPTY_IDS;
    return this.getPostChildrenMap(postId).get(parentId) ?? EMPTY_IDS;
  }

  /** The post's pieces of work, in their order. */
  getPostWorkIds(postId: Id | null): readonly Id[] {
    if (postId === null) return EMPTY_IDS;
    let cached = this.postWorkIdsCache.get(postId);
    if (!cached) {
      const ids = [...this.work.values()].filter((w) => w.post === postId).map((w) => w.id);
      cached = ids.length ? ids.sort((a, b) => a - b) : EMPTY_IDS;
      this.postWorkIdsCache.set(postId, cached);
    }
    return cached;
  }

  /** The post's questions, in their order. */
  getPostQuestionIds(postId: Id | null): readonly Id[] {
    if (postId === null) return EMPTY_IDS;
    let cached = this.postQuestionIdsCache.get(postId);
    if (!cached) {
      const ids = [...this.question.values()].filter((q) => q.post === postId).map((q) => q.id);
      cached = ids.length ? ids.sort((a, b) => a - b) : EMPTY_IDS;
      this.postQuestionIdsCache.set(postId, cached);
    }
    return cached;
  }

  getPostQuestions(postId: Id | null): readonly Question[] {
    if (postId === null) return EMPTY_QUESTIONS;
    let cached = this.postQuestionsCache.get(postId);
    if (!cached) {
      const list = [...this.question.values()].filter((q) => q.post === postId).sort((a, b) => a.id - b.id);
      cached = list.length ? list : EMPTY_QUESTIONS;
      this.postQuestionsCache.set(postId, cached);
    }
    return cached;
  }

  getPostSessionIds(postId: Id | null): readonly Id[] {
    if (postId === null) return EMPTY_IDS;
    let cached = this.postSessionIdsCache.get(postId);
    if (!cached) {
      const ids = [...this.session.values()]
        .filter((s) => s.post === postId)
        .sort((a, b) => a.id - b.id)
        .map((s) => s.id);
      cached = ids.length ? ids : EMPTY_IDS;
      this.postSessionIdsCache.set(postId, cached);
    }
    return cached;
  }

  /** The post's comments, in their order. */
  getPostComments(postId: Id | null): readonly Comment[] {
    return this.rowsOf(postId, this.comment, this.postCommentsCache, EMPTY_COMMENTS);
  }

  /** The post's pieces of work as they stand, in their order (topic `workRows:`, told of every change). */
  getPostWorks(postId: Id | null): readonly Work[] {
    return this.rowsOf(postId, this.work, this.postWorksCache, EMPTY_WORKS);
  }

  /** The post's sessions as they stand, in their order. */
  getPostSessions(postId: Id | null): readonly Session[] {
    return this.rowsOf(postId, this.session, this.postSessionsCache, EMPTY_SESSIONS);
  }

  private rowsOf<T extends { id: Id; post: Id }>(
    postId: Id | null,
    table: ReadonlyMap<Id, T>,
    cache: Map<Id, readonly T[]>,
    empty: readonly T[],
  ): readonly T[] {
    if (postId === null) return empty;
    let cached = cache.get(postId);
    if (!cached) {
      const list = [...table.values()].filter((r) => r.post === postId).sort((a, b) => a.id - b.id);
      cached = list.length ? list : empty;
      cache.set(postId, cached);
    }
    return cached;
  }

  getPendingPosts(projectId: Id | null): readonly PendingPost[] {
    if (projectId === null) return EMPTY_PENDING_POSTS;
    let cached = this.pendingPostsCache.get(projectId);
    if (!cached) {
      const list = [...this.pendingPosts.values()]
        .filter((p) => p.project === projectId)
        .sort((a, b) => b.created_at - a.created_at);
      cached = list.length ? list : EMPTY_PENDING_POSTS;
      this.pendingPostsCache.set(projectId, cached);
    }
    return cached;
  }

  getPendingComments(postId: Id | null): readonly PendingComment[] {
    if (postId === null) return EMPTY_PENDING_COMMENTS;
    let cached = this.pendingCommentsCache.get(postId);
    if (!cached) {
      const list = [...this.pendingComments.values()]
        .filter((c) => c.post === postId)
        .sort((a, b) => a.created_at - b.created_at);
      cached = list.length ? list : EMPTY_PENDING_COMMENTS;
      this.pendingCommentsCache.set(postId, cached);
    }
    return cached;
  }

  // ---------------------------------------------------------------- mutations

  setConnection(patch: Partial<ConnectionSnapshot>): void {
    const next: ConnectionSnapshot = { ...this.connection, ...patch };
    if (
      next.state === this.connection.state &&
      next.showReconnecting === this.connection.showReconnecting &&
      next.bootError === this.connection.bootError
    ) {
      return;
    }
    this.connection = next;
    emit(this.statusListeners);
  }

  applySync(sync: Sync): void {
    const changedRows: string[] = [];
    const changedTopics = new Set<string>();
    const changedNow = new Set<string>();
    const postChanges: Array<{ prev: Post | undefined; next: Post }> = [];

    if (this.syncRev !== sync.rev) {
      this.syncRev = sync.rev;
      changedTopics.add("sync");
    }

    if (sync.reset) {
      changedTopics.add("working");
      for (const id of this.project.keys()) changedRows.push(`project:${id}`);
      for (const id of this.member.keys()) changedRows.push(`member:${id}`);
      for (const id of this.post.keys()) changedRows.push(`post:${id}`);
      for (const id of this.comment.keys()) changedRows.push(`comment:${id}`);
      for (const id of this.work.keys()) changedRows.push(`work:${id}`);
      for (const id of this.question.keys()) changedRows.push(`question:${id}`);
      for (const id of this.session.keys()) changedRows.push(`session:${id}`);
      for (const id of this.now.keys()) changedNow.add(String(id));

      this.project.clear();
      this.member.clear();
      this.post.clear();
      this.comment.clear();
      this.work.clear();
      this.question.clear();
      this.session.clear();
      this.now.clear();

      this.projectIdsCache = null;
      this.projectMembersCache.clear();
      this.projectPostIdsCache.clear();
      this.projectPostGroupsCache.clear();
      this.homeGroupsCache.clear();
      this.projectPostTitlesCache.clear();
      this.workingPostsCache.clear();
      this.splitsByCommentIndex = null;
      this.splitsByPostIndex = null;
      this.joinedByPostIndex = null;
      this.postCommentIdsCache.clear();
      this.postCommentIndexCache.clear();
      this.postChildrenCache.clear();
      this.postWorkIdsCache.clear();
      this.postQuestionIdsCache.clear();
      this.postQuestionsCache.clear();
      this.postSessionIdsCache.clear();
      this.postCommentsCache.clear();
      this.postWorksCache.clear();
      this.postSessionsCache.clear();

      for (const topic of this.tableListeners.keys()) changedTopics.add(topic);
    }

    const { rows } = sync;

    if (rows.project.length) {
      this.projectIdsCache = null;
      changedTopics.add("projects");
      for (const r of rows.project) {
        this.project.set(r.id, r);
        changedRows.push(`project:${r.id}`);
      }
    }

    if (rows.member.length) {
      for (const r of rows.member) {
        const prev = this.member.get(r.id);
        this.member.set(r.id, r);
        changedRows.push(`member:${r.id}`);
        this.projectMembersCache.delete(r.project);
        changedTopics.add(`members:${r.project}`);
        if (prev && prev.project !== r.project) {
          this.projectMembersCache.delete(prev.project);
          changedTopics.add(`members:${prev.project}`);
        }
      }
    }

    if (rows.post.length) {
      const workingChangedProjects = new Set<Id>();
      for (const r of rows.post) {
        const prev = this.post.get(r.id);
        postChanges.push({ prev, next: r });
        this.post.set(r.id, r);
        changedRows.push(`post:${r.id}`);
        this.projectPostIdsCache.delete(r.project);
        this.projectPostGroupsCache.delete(r.project);
        this.homeGroupsCache.delete(r.project);
        changedTopics.add(`posts:${r.project}`);

        const titleChanged = !prev || prev.project !== r.project || prev.n !== r.n || prev.title !== r.title;
        if (titleChanged) {
          this.projectPostTitlesCache.delete(r.project);
          changedTopics.add(`postTitles:${r.project}`);
          if (prev && prev.project !== r.project) {
            this.projectPostTitlesCache.delete(prev.project);
            changedTopics.add(`postTitles:${prev.project}`);
          }
        }

        const workingChanged =
          !prev ||
          prev.project !== r.project ||
          prev.working.length !== r.working.length ||
          prev.working.some((m, i) => m !== r.working[i]) ||
          (r.working.length > 0 && (prev.title !== r.title || prev.active_at !== r.active_at));
        if (workingChanged) {
          workingChangedProjects.add(r.project);
          if (prev && prev.project !== r.project) workingChangedProjects.add(prev.project);
        }

        if (prev && prev.project !== r.project) {
          this.projectPostIdsCache.delete(prev.project);
          this.projectPostGroupsCache.delete(prev.project);
          this.homeGroupsCache.delete(prev.project);
          changedTopics.add(`posts:${prev.project}`);
        }
        if (r.origin) {
          this.splitsByPostIndex = null;
          this.splitsByCommentIndex = null;
          changedTopics.add(`splits:post:${r.origin.post}`);
          if (r.origin.comment !== null) {
            changedTopics.add(`splits:comment:${r.origin.comment}`);
          }
        }
        if (prev?.origin && (prev.origin.post !== r.origin?.post || prev.origin.comment !== r.origin?.comment)) {
          this.splitsByPostIndex = null;
          this.splitsByCommentIndex = null;
          changedTopics.add(`splits:post:${prev.origin.post}`);
          if (prev.origin.comment !== null) {
            changedTopics.add(`splits:comment:${prev.origin.comment}`);
          }
        }
        if (r.joined !== null) {
          this.joinedByPostIndex = null;
          changedTopics.add(`joined:post:${r.joined}`);
        }
        if (prev?.joined !== null && prev?.joined !== undefined && prev.joined !== r.joined) {
          this.joinedByPostIndex = null;
          changedTopics.add(`joined:post:${prev.joined}`);
        }
        const pending = this.pendingPosts.get(r.key);
        if (pending) {
          this.pendingPosts.delete(r.key);
          this.pendingPostsCache.delete(pending.project);
          changedTopics.add(`pendingPosts:${pending.project}`);
        }
      }
      for (const projectId of workingChangedProjects) {
        this.workingPostsCache.delete(projectId);
        changedTopics.add(`workingPosts:${projectId}`);
      }
      if (workingChangedProjects.size) changedTopics.add("working");
    }

    if (rows.comment.length) {
      for (const r of rows.comment) {
        const prev = this.comment.get(r.id);
        this.comment.set(r.id, r);
        changedRows.push(`comment:${r.id}`);
        this.postCommentIdsCache.delete(r.post);
        this.postCommentIndexCache.delete(r.post);
        this.postChildrenCache.delete(r.post);
        this.postCommentsCache.delete(r.post);
        changedTopics.add(`comments:${r.post}`);
        changedTopics.add(`children:${r.post}:${r.parent ?? "root"}`);
        if (prev && (prev.post !== r.post || prev.parent !== r.parent)) {
          this.postCommentIdsCache.delete(prev.post);
          this.postCommentIndexCache.delete(prev.post);
          this.postChildrenCache.delete(prev.post);
          this.postCommentsCache.delete(prev.post);
          changedTopics.add(`comments:${prev.post}`);
          changedTopics.add(`children:${prev.post}:${prev.parent ?? "root"}`);
        }
        const pending = this.pendingComments.get(r.key);
        if (pending) {
          this.pendingComments.delete(r.key);
          this.pendingCommentsCache.delete(pending.post);
          changedTopics.add(`pendingComments:${pending.post}`);
        }
      }
    }

    for (const r of rows.work) {
      // its row changes often, which pieces there are seldom does
      if (!this.work.has(r.id)) {
        this.postWorkIdsCache.delete(r.post);
        changedTopics.add(`works:${r.post}`);
      }
      this.work.set(r.id, r);
      this.postWorksCache.delete(r.post);
      changedTopics.add(`workRows:${r.post}`);
      changedRows.push(`work:${r.id}`);
    }

    for (const r of rows.question) {
      if (!this.question.has(r.id)) {
        this.postQuestionIdsCache.delete(r.post);
      }
      this.postQuestionsCache.delete(r.post);
      changedTopics.add(`questions:${r.post}`);
      this.question.set(r.id, r);
      changedRows.push(`question:${r.id}`);
    }

    if (rows.session.length) {
      for (const r of rows.session) {
        const prev = this.session.get(r.id);
        this.session.set(r.id, r);
        changedRows.push(`session:${r.id}`);
        this.postSessionIdsCache.delete(r.post);
        this.postSessionsCache.delete(r.post);
        changedTopics.add(`sessions:${r.post}`);
        if (r.state !== "working" && this.now.delete(r.id)) {
          changedNow.add(String(r.id));
        }
        if (prev && prev.post !== r.post) {
          this.postSessionIdsCache.delete(prev.post);
          this.postSessionsCache.delete(prev.post);
          changedTopics.add(`sessions:${prev.post}`);
        }
      }
    }

    for (const key of new Set(changedRows)) emit(this.rowListeners.get(key));
    for (const topic of changedTopics) emit(this.tableListeners.get(topic));
    for (const sid of changedNow) emit(this.nowListeners.get(sid));
    if (sync.reset || postChanges.length > 0) {
      const event: PostSyncEvent = { reset: sync.reset, changes: postChanges };
      for (const fn of [...this.postSyncListeners]) fn(event);
    }
  }

  applyNow(now: Now): void {
    const prev = this.now.get(now.session) ?? null;
    if (prev === now.text) return;
    if (now.text === null) this.now.delete(now.session);
    else this.now.set(now.session, now.text);
    emit(this.nowListeners.get(String(now.session)));
  }

  /** Drops all ephemeral `now` lines (called on reconnect so lines from finished turns do not linger). */
  clearNow(): void {
    if (this.now.size === 0) return;
    const ids = [...this.now.keys()];
    this.now.clear();
    for (const id of ids) emit(this.nowListeners.get(String(id)));
  }

  /** Drops cached per-post detail rows (`comment`, `work`, `question`, `session`, `now`) and derived caches
   *  for a closed post so memory stays bounded across a full day of opening many posts. */
  evictPost(postId: Id): void {
    const changedRows: string[] = [];
    const changedTopics = new Set<string>();
    const changedNow: string[] = [];

    for (const [id, c] of this.comment) {
      if (c.post !== postId) continue;
      this.comment.delete(id);
      if (this.rowListeners.has(`comment:${id}`)) changedRows.push(`comment:${id}`);
      const childTopic = `children:${postId}:${c.parent ?? "root"}`;
      if (this.tableListeners.has(childTopic)) changedTopics.add(childTopic);
    }
    for (const [id, w] of this.work) {
      if (w.post !== postId) continue;
      this.work.delete(id);
      if (this.rowListeners.has(`work:${id}`)) changedRows.push(`work:${id}`);
    }
    for (const [id, q] of this.question) {
      if (q.post !== postId) continue;
      this.question.delete(id);
      if (this.rowListeners.has(`question:${id}`)) changedRows.push(`question:${id}`);
    }
    for (const [id, s] of this.session) {
      if (s.post !== postId) continue;
      this.session.delete(id);
      if (this.rowListeners.has(`session:${id}`)) changedRows.push(`session:${id}`);
      if (this.now.delete(id) && this.nowListeners.has(String(id))) changedNow.push(String(id));
    }

    this.postCommentIdsCache.delete(postId);
    this.postCommentIndexCache.delete(postId);
    this.postChildrenCache.delete(postId);
    this.postWorkIdsCache.delete(postId);
    this.postQuestionIdsCache.delete(postId);
    this.postQuestionsCache.delete(postId);
    this.postSessionIdsCache.delete(postId);
    this.postCommentsCache.delete(postId);
    this.postWorksCache.delete(postId);
    this.postSessionsCache.delete(postId);

    for (const topic of [
      `comments:${postId}`,
      `works:${postId}`,
      `workRows:${postId}`,
      `questions:${postId}`,
      `sessions:${postId}`,
    ]) {
      if (this.tableListeners.has(topic)) changedTopics.add(topic);
    }

    for (const key of changedRows) emit(this.rowListeners.get(key));
    for (const topic of changedTopics) emit(this.tableListeners.get(topic));
    for (const sid of changedNow) emit(this.nowListeners.get(sid));
  }

  addPendingPost(item: PendingPost): void {
    // If the real post with this key already landed, skip adding a duplicate pending row.
    for (const p of this.post.values()) {
      if (p.key === item.key) return;
    }
    this.pendingPosts.set(item.key, item);
    this.pendingPostsCache.delete(item.project);
    emit(this.tableListeners.get(`pendingPosts:${item.project}`));
  }

  addPendingComment(item: PendingComment): void {
    for (const c of this.comment.values()) {
      if (c.key === item.key) return;
    }
    this.pendingComments.set(item.key, item);
    this.pendingCommentsCache.delete(item.post);
    emit(this.tableListeners.get(`pendingComments:${item.post}`));
  }

  setPendingError(key: string, error: PendingError | null): void {
    const post = this.pendingPosts.get(key);
    if (post) {
      this.pendingPosts.set(key, { ...post, error });
      this.pendingPostsCache.delete(post.project);
      emit(this.tableListeners.get(`pendingPosts:${post.project}`));
      return;
    }
    const comment = this.pendingComments.get(key);
    if (comment) {
      this.pendingComments.set(key, { ...comment, error });
      this.pendingCommentsCache.delete(comment.post);
      emit(this.tableListeners.get(`pendingComments:${comment.post}`));
    }
  }

  removePending(key: string): void {
    const post = this.pendingPosts.get(key);
    if (post) {
      this.pendingPosts.delete(key);
      this.pendingPostsCache.delete(post.project);
      emit(this.tableListeners.get(`pendingPosts:${post.project}`));
      return;
    }
    const comment = this.pendingComments.get(key);
    if (comment) {
      this.pendingComments.delete(key);
      this.pendingCommentsCache.delete(comment.post);
      emit(this.tableListeners.get(`pendingComments:${comment.post}`));
    }
  }
}
