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
  type Session,
  type Sync,
  type Work,
} from "@quattro/contract";

export type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";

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
}

export type TableName = "project" | "member" | "post" | "comment" | "work" | "question" | "session";

type Listener = () => void;

const EMPTY_IDS: readonly Id[] = Object.freeze([]);
const EMPTY_MEMBERS: readonly Member[] = Object.freeze([]);
const EMPTY_POST_GROUPS: Readonly<{ doing: readonly Id[]; done: readonly Id[] }> = Object.freeze({
  doing: EMPTY_IDS,
  done: EMPTY_IDS,
});
const EMPTY_PENDING_POSTS: readonly PendingPost[] = Object.freeze([]);
const EMPTY_PENDING_COMMENTS: readonly PendingComment[] = Object.freeze([]);
const EMPTY_COMMENT_INDEX: CommentIndex = Object.freeze({
  ids: EMPTY_IDS,
  parentOf: new Map<Id, Id | null>(),
  childrenByParent: new Map<Id | null, readonly Id[]>(),
  latestByAuthor: new Map<Id, Id>(),
  bossCommentIds: EMPTY_IDS,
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

  private rowListeners = new Map<string, Set<Listener>>();
  private tableListeners = new Map<string, Set<Listener>>();
  private nowListeners = new Map<string, Set<Listener>>();
  private statusListeners = new Set<Listener>();

  // Cached derived snapshots so useSyncExternalStore gets stable references.
  private projectIdsCache: readonly Id[] | null = null;
  private projectMembersCache = new Map<Id, readonly Member[]>();
  private projectPostIdsCache = new Map<Id, Readonly<{ doing: readonly Id[]; done: readonly Id[] }>>();
  private postCommentIdsCache = new Map<Id, readonly Id[]>();
  private postCommentIndexCache = new Map<Id, CommentIndex>();
  private postChildrenCache = new Map<Id, Map<Id | null, readonly Id[]>>();
  private postWorkIdsCache = new Map<Id, readonly Id[]>();
  private postSessionIdsCache = new Map<Id, readonly Id[]>();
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
    if (projectId === null) return EMPTY_POST_GROUPS;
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
      cached = doing.length || done.length ? { doing, done } : EMPTY_POST_GROUPS;
      this.projectPostIdsCache.set(projectId, cached);
    }
    return cached;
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
        const childrenByParent = this.getPostChildrenMap(postId);
        for (const c of list) {
          ids.push(c.id);
          parentOf.set(c.id, c.parent);
          if (c.author !== null) latestByAuthor.set(c.author, c.id);
          else bossCommentIds.push(c.id);
        }
        cached = {
          ids,
          parentOf,
          childrenByParent,
          latestByAuthor,
          bossCommentIds: bossCommentIds.length ? bossCommentIds : EMPTY_IDS,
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

    if (sync.reset) {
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
      this.postCommentIdsCache.clear();
      this.postCommentIndexCache.clear();
      this.postChildrenCache.clear();
      this.postWorkIdsCache.clear();
      this.postSessionIdsCache.clear();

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
      for (const r of rows.post) {
        const prev = this.post.get(r.id);
        this.post.set(r.id, r);
        changedRows.push(`post:${r.id}`);
        this.projectPostIdsCache.delete(r.project);
        changedTopics.add(`posts:${r.project}`);
        if (prev && prev.project !== r.project) {
          this.projectPostIdsCache.delete(prev.project);
          changedTopics.add(`posts:${prev.project}`);
        }
        const pending = this.pendingPosts.get(r.key);
        if (pending) {
          this.pendingPosts.delete(r.key);
          this.pendingPostsCache.delete(pending.project);
          changedTopics.add(`pendingPosts:${pending.project}`);
        }
      }
    }

    if (rows.comment.length) {
      for (const r of rows.comment) {
        const prev = this.comment.get(r.id);
        this.comment.set(r.id, r);
        changedRows.push(`comment:${r.id}`);
        this.postCommentIdsCache.delete(r.post);
        this.postCommentIndexCache.delete(r.post);
        this.postChildrenCache.delete(r.post);
        changedTopics.add(`comments:${r.post}`);
        changedTopics.add(`children:${r.post}:${r.parent ?? "root"}`);
        if (prev && (prev.post !== r.post || prev.parent !== r.parent)) {
          this.postCommentIdsCache.delete(prev.post);
          this.postCommentIndexCache.delete(prev.post);
          this.postChildrenCache.delete(prev.post);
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
      changedRows.push(`work:${r.id}`);
    }

    for (const r of rows.question) {
      this.question.set(r.id, r);
      changedRows.push(`question:${r.id}`);
    }

    if (rows.session.length) {
      for (const r of rows.session) {
        const prev = this.session.get(r.id);
        this.session.set(r.id, r);
        changedRows.push(`session:${r.id}`);
        this.postSessionIdsCache.delete(r.post);
        changedTopics.add(`sessions:${r.post}`);
        if (r.state !== "working" && this.now.delete(r.id)) {
          changedNow.add(String(r.id));
        }
        if (prev && prev.post !== r.post) {
          this.postSessionIdsCache.delete(prev.post);
          changedTopics.add(`sessions:${prev.post}`);
        }
      }
    }

    for (const key of new Set(changedRows)) emit(this.rowListeners.get(key));
    for (const topic of changedTopics) emit(this.tableListeners.get(topic));
    for (const sid of changedNow) emit(this.nowListeners.get(sid));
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
