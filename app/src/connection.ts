// Live connection to the core: WebSocket `/live` for row sync + ephemeral `now` lines, HTTP
// `POST /do` for writes with UUID `key` idempotency, automatic reconnect with per-post `post_since`,
// and resending unsent requests after disconnect.
import {
  type About,
  type Did,
  type Engine,
  type EngineInfo,
  type File as ContractFile,
  type FindResult,
  type Id,
  type Ms,
  type Origin,
  type Push,
  type Refusal,
  type Refused,
  type Request,
  type Rev,
  type Watch,
  type WeChat,
  type WeChatAct,
} from "@quattro/contract";

import {
  type ChangeList,
  type ChangeSide,
  ChangesRefusedError,
  type ChangesTarget,
  type FilePatch,
} from "./changes.ts";
import { type Store } from "./store.ts";
import { getText } from "./text.ts";

export interface SaveMemberInput {
  project: Id;
  member: Id | null;
  name: string;
  role: string;
  engine: Engine;
  model: string | null;
}

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

export class RefusedError extends Error {
  readonly code: Refusal;
  constructor(code: Refusal, message: string) {
    super(message);
    this.name = "RefusedError";
    this.code = code;
  }
}

export interface CoreTarget {
  url: string;
  token: string;
}

export interface ConnectionOptions {
  /** Resolves the core's current URL and token (called at start and on reconnect). */
  resolveTarget: () => Promise<CoreTarget>;
  /** Initial reconnect delay in ms (doubles up to 2000ms). Tests pass a small value. */
  reconnectMs?: number;
  /** Delay before showing the top "Reconnecting…" notice (default 2000ms). */
  noticeDelayMs?: number;
  /** localStorage key for persisting unsent posts/comments across restarts (`null` disables). */
  storageKey?: string | null;
  /** Custom Storage implementation (defaults to globalThis.localStorage when available). */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** Custom WebSocket constructor (defaults to globalThis.WebSocket). */
  WebSocket?: typeof WebSocket;
  /** Custom fetch function (defaults to globalThis.fetch). */
  fetch?: typeof fetch;
  /** Maximum number of recently opened posts kept cached in memory (default 12). */
  maxCachedPosts?: number;
}

interface OutboxEntry {
  request: Request;
  created_at: Ms;
  inFlight: boolean;
  failed: boolean;
  resolvers: Array<(did: Did | null) => void>;
  rejecters: Array<(err: Error) => void>;
}

interface PersistedOutboxItem {
  request: Request;
  created_at: Ms;
}

const DEFAULT_OUTBOX_KEY = "quattro.forum.outbox.v1";
const DEFAULT_FAKE_URL = "http://127.0.0.1:47700";
const DEFAULT_FAKE_TOKEN = "fake";
const DEFAULT_MAX_CACHED_POSTS = 12;

export function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Resolves the core target: via the Tauri shell when running as a desktop app, else the fake core
 *  (overridable by `?url=…&token=…` in browser tests). */
export async function defaultResolveTarget(): Promise<CoreTarget> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<CoreTarget>("ensure_core");
  }
  if (typeof window !== "undefined") {
    const q = new URLSearchParams(window.location.search);
    const url = q.get("url") || DEFAULT_FAKE_URL;
    const token = q.get("token") || DEFAULT_FAKE_TOKEN;
    return { url, token };
  }
  return { url: DEFAULT_FAKE_URL, token: DEFAULT_FAKE_TOKEN };
}

/** Opens the native folder picker in Tauri, or prompts in browser dev mode. */
export async function defaultPickFolder(): Promise<string | null> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false });
    return typeof picked === "string" ? picked : null;
  }
  if (typeof window !== "undefined") {
    const entered = window.prompt(getText().empty.folderPath);
    return entered?.trim() || null;
  }
  return null;
}

/** The boss has the window before them. */
export function isWindowActive(): boolean {
  if (typeof document === "undefined") return false;
  return document.visibilityState === "visible" && document.hasFocus();
}

function wsUrl(httpUrl: string, token: string): string {
  const base = httpUrl.replace(/^http/i, "ws").replace(/\/+$/, "");
  return `${base}/live?token=${encodeURIComponent(token)}`;
}

function makeKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function changesQuery(target: ChangesTarget): string {
  return "post" in target
    ? `post=${encodeURIComponent(String(target.post))}`
    : `work=${encodeURIComponent(String(target.work))}`;
}

async function readChangesRefusal(res: Response): Promise<ChangesRefusedError> {
  let code: Refusal = "invalid";
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { code?: Refusal; message?: string };
    if (body?.code) code = body.code;
    if (typeof body?.message === "string") message = body.message;
  } catch {
    // keep fallback
  }
  return new ChangesRefusedError(code, message);
}

export class Connection {
  readonly store: Store;
  private readonly resolveTarget: () => Promise<CoreTarget>;
  private readonly baseReconnectMs: number;
  private readonly noticeDelayMs: number;
  private readonly storageKey: string | null;
  private readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  private readonly Ws: typeof WebSocket;
  private readonly httpFetch: typeof fetch;
  private readonly maxCachedPosts: number;

  private target: CoreTarget | null = null;
  private targetListeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private closed = false;
  private started = false;
  private hydrated = false;
  private reconnectAttempt = 0;
  private targetFailures = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  private db: string | null = null;
  private since: Rev = 0;
  private watchedPost: Id | null = null;
  /** What the core was last told of the window; it holds back what goes to the boss's phone. */
  private front = false;
  private postSince = new Map<Id, Rev>();
  private cachedPosts = new Set<Id>();
  private outbox = new Map<string, OutboxEntry>();

  constructor(store: Store, options: ConnectionOptions) {
    this.store = store;
    this.resolveTarget = options.resolveTarget;
    this.baseReconnectMs = options.reconnectMs ?? 200;
    this.noticeDelayMs = options.noticeDelayMs ?? 2000;
    this.storageKey = options.storageKey === undefined ? DEFAULT_OUTBOX_KEY : options.storageKey;
    this.storage =
      options.storage !== undefined
        ? options.storage
        : typeof globalThis !== "undefined" && "localStorage" in globalThis
          ? globalThis.localStorage
          : null;
    this.Ws = options.WebSocket ?? globalThis.WebSocket;
    this.httpFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.maxCachedPosts = Math.max(1, options.maxCachedPosts ?? DEFAULT_MAX_CACHED_POSTS);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.closed = false;
    if (typeof document !== "undefined") {
      window.addEventListener("focus", this.tellFront);
      window.addEventListener("blur", this.tellFront);
      document.addEventListener("visibilitychange", this.tellFront);
    }
    if (!this.hydrated) {
      this.hydrated = true;
      this.hydrateOutbox();
    }
    void this.connect();
  }

  stop(): void {
    this.closed = true;
    this.started = false;
    if (typeof document !== "undefined") {
      window.removeEventListener("focus", this.tellFront);
      window.removeEventListener("blur", this.tellFront);
      document.removeEventListener("visibilitychange", this.tellFront);
    }
    this.clearTimers();
    if (this.socket) {
      this.socket.onopen = null;
      this.socket.onmessage = null;
      this.socket.onclose = null;
      this.socket.onerror = null;
      try {
        this.socket.close();
      } catch {
        // ignore close errors
      }
      this.socket = null;
    }
  }

  /** Retry connecting after a boot failure. */
  reconnectNow(): void {
    if (this.closed) return;
    this.clearTimers();
    this.reconnectAttempt = 0;
    this.targetFailures = 0;
    this.store.setConnection({ state: "connecting", bootError: null });
    void this.connect();
  }

  /** Tell the core which post is open so `/live` streams its comments, sessions and `now` lines. */
  watchPost(postId: Id | null): void {
    if (this.watchedPost === postId) return;
    this.watchedPost = postId;
    // Ephemeral `now` lines belong strictly to the watched post; core pushes fresh ones for the next post.
    this.store.clearNow();
    if (postId !== null) this.touchCachedPost(postId);
    this.pruneCachedPosts();
    if (this.socket && this.socket.readyState === this.Ws.OPEN) {
      this.sendWatch(this.socket);
    }
  }

  private tellFront = (): void => {
    if (this.front === isWindowActive()) return;
    if (this.socket && this.socket.readyState === this.Ws.OPEN) this.sendWatch(this.socket);
  };

  private touchCachedPost(postId: Id): void {
    this.cachedPosts.delete(postId);
    this.cachedPosts.add(postId);
  }

  private pruneCachedPosts(): void {
    if (this.cachedPosts.size <= this.maxCachedPosts) return;
    for (const id of [...this.cachedPosts]) {
      if (this.cachedPosts.size <= this.maxCachedPosts) break;
      if (id === this.watchedPost) continue;
      if (this.store.getPendingComments(id).length > 0) continue;
      this.cachedPosts.delete(id);
      this.postSince.delete(id);
      this.store.evictPost(id);
    }
  }

  getPostSince(postId: Id): Rev {
    return this.postSince.get(postId) ?? 0;
  }

  getTarget(): CoreTarget | null {
    return this.target;
  }

  subscribeTarget(fn: () => void): () => void {
    this.targetListeners.add(fn);
    return () => this.targetListeners.delete(fn);
  }

  private setTarget(next: CoreTarget | null): void {
    if (this.target?.url === next?.url && this.target?.token === next?.token) return;
    this.target = next;
    for (const fn of [...this.targetListeners]) fn();
  }

  /** Builds a browser-loadable URL for `quattro:file/<id>`, or `null` before connected. */
  getFileUrl(fileId: Id): string | null {
    if (!this.target) return null;
    return `${this.target.url.replace(/\/+$/, "")}/file/${fileId}?token=${encodeURIComponent(this.target.token)}`;
  }

  /** Creates or opens a project folder in the core. Rejects with `RefusedError` if refused. */
  async createProject(path: string): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "project", path });
  }

  /** Points an existing project at another folder in the core. Rejects with `RefusedError` if refused. */
  async moveProject(project: Id, path: string): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "move", project, path });
  }

  /** Removes a project from Quattro without touching its folder. Rejects with `RefusedError` if refused. */
  async removeProject(project: Id, stop: boolean): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "remove", project, stop });
  }

  /** Creates a new post optimistically, replacing the pending row when the real row arrives. */
  createPost(project: Id, body: string, origin: Origin | null = null): Promise<Did | null> {
    const key = makeKey();
    const created_at = Date.now();
    if (origin === null) {
      this.store.addPendingPost({ key, project, body, created_at, error: null });
    }
    return this.enqueue({ key, do: "post", project, body, origin }, created_at);
  }

  /** Splits a comment (or post) off into a new post of its own. Rejects with `RefusedError` if refused. */
  async split(project: Id, body: string, origin: Origin): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "post", project, body, origin });
  }

  /** Joins `post` into `into`. Rejects with `RefusedError` if refused (e.g. `conflict`). */
  async join(post: Id, into: Id): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "join", post, into });
  }

  /** Answers an open question (by picking an option index, writing words, or both). */
  async answer(question: Id, option: number | null, body: string | null = null): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "answer", question, option, body });
  }

  /** Stops running turns in `post` (or a single `work` piece). */
  async stopPost(post: Id, work: Id | null = null): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "stop", post, work });
  }

  /** Resumes a halted or failed post (or a single stopped `work` piece). */
  async resume(post: Id, work: Id | null = null): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "resume", post, work });
  }

  /** Ticks off what was left for the boss on a solved post (`todo` becomes `null`). */
  async ticked(post: Id): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "ticked", post });
  }

  /** Marks `post` as seen by the boss right now. Best-effort when connected. */
  async seen(post: Id): Promise<void> {
    if (!this.target || this.closed) return;
    try {
      await this.httpFetch(`${this.target.url.replace(/\/+$/, "")}/do`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.target.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key: makeKey(), do: "seen", post } satisfies Request),
      });
    } catch {
      // ignore transient network errors; next focus or news sync will resend
    }
  }

  /** Adds or edits a standing member. Rejects with `RefusedError` if refused; never enters outbox. */
  async saveMember(input: SaveMemberInput): Promise<Did> {
    return await this.sendImmediate({
      key: makeKey(),
      do: "member",
      project: input.project,
      member: input.member,
      name: input.name,
      role: input.role,
      engine: input.engine,
      model: input.model,
    });
  }

  /** Lets a standing member leave the project. Rejects with `RefusedError` if refused. */
  async leaveMember(member: Id): Promise<Did> {
    return await this.sendImmediate({ key: makeKey(), do: "leave", member });
  }

  /** Searches posts and comments in `project` (`GET /find`). */
  async find(project: Id, query: string, signal?: AbortSignal, section?: string | null): Promise<FindResult> {
    const trimmed = query.trim();
    if (!trimmed || !this.target) return { hits: [], more: false, near: false };
    const base = this.target.url.replace(/\/+$/, "");
    const params = new URLSearchParams({ project: String(project), q: trimmed });
    if (section) params.set("section", section);
    const res = await this.httpFetch(`${base}/find?${params.toString()}`, {
      headers: { Authorization: `Bearer ${this.target.token}` },
      signal,
    });
    if (!res.ok) return { hits: [], more: false, near: false };
    return (await res.json()) as FindResult;
  }

  /** Lists available engines and their models (`GET /engines`). */
  async getEngines(signal?: AbortSignal): Promise<EngineInfo[]> {
    if (!this.target) return [];
    const base = this.target.url.replace(/\/+$/, "");
    const res = await this.httpFetch(`${base}/engines`, {
      headers: { Authorization: `Bearer ${this.target.token}` },
      signal,
    });
    if (!res.ok) return [];
    return (await res.json()) as EngineInfo[];
  }

  /** Lists changed files for a post or piece of work (`GET /changes`). */
  async getChanges(target: ChangesTarget, signal?: AbortSignal): Promise<ChangeList> {
    if (!this.target) throw new Error("not connected to core");
    const base = this.target.url.replace(/\/+$/, "");
    const res = await this.httpFetch(`${base}/changes?${changesQuery(target)}`, {
      headers: { Authorization: `Bearer ${this.target.token}` },
      signal,
    });
    if (!res.ok) throw await readChangesRefusal(res);
    return (await res.json()) as ChangeList;
  }

  /** Fetches the unified diff patch for one file (`GET /changes/file`). */
  async getChangeFile(target: ChangesTarget, filePath: string, signal?: AbortSignal): Promise<FilePatch> {
    if (!this.target) throw new Error("not connected to core");
    const base = this.target.url.replace(/\/+$/, "");
    const res = await this.httpFetch(
      `${base}/changes/file?${changesQuery(target)}&path=${encodeURIComponent(filePath)}`,
      {
        headers: { Authorization: `Bearer ${this.target.token}` },
        signal,
      },
    );
    if (!res.ok) throw await readChangesRefusal(res);
    return (await res.json()) as FilePatch;
  }

  /** Fetches the old or new side of a changed image (`GET /changes/image`), or `null` on 404 when absent. */
  async getChangeImage(
    target: ChangesTarget,
    filePath: string,
    side: ChangeSide,
    signal?: AbortSignal,
  ): Promise<Blob | null> {
    if (!this.target) throw new Error("not connected to core");
    const base = this.target.url.replace(/\/+$/, "");
    const res = await this.httpFetch(
      `${base}/changes/image?${changesQuery(target)}&path=${encodeURIComponent(filePath)}&side=${side}`,
      {
        headers: { Authorization: `Bearer ${this.target.token}` },
        signal,
      },
    );
    if (res.status === 404) {
      if (res.headers.get("content-type")?.includes("application/json")) {
        const err = await readChangesRefusal(res);
        if (err.code === "gone") throw err;
      }
      return null;
    }
    if (!res.ok) throw await readChangesRefusal(res);
    return await res.blob();
  }

  /** The core itself: version, data folder, since when it runs (`GET /about`). */
  async getAbout(signal?: AbortSignal): Promise<About | null> {
    if (!this.target) return null;
    const res = await this.httpFetch(`${this.target.url.replace(/\/+$/, "")}/about`, {
      headers: { Authorization: `Bearer ${this.target.token}` },
      signal,
    });
    return res.ok ? ((await res.json()) as About) : null;
  }

  /** The boss's phone: how it stands (`GET /wechat`); `null` when the core cannot be asked. */
  async getWeChat(signal?: AbortSignal): Promise<WeChat | null> {
    if (!this.target) return null;
    const res = await this.httpFetch(`${this.target.url.replace(/\/+$/, "")}/wechat`, {
      headers: { Authorization: `Bearer ${this.target.token}` },
      signal,
    });
    return res.ok ? ((await res.json()) as WeChat) : null;
  }

  /** Connects, switches or disconnects it (`POST /wechat`). Rejects with `RefusedError` if refused. */
  async setWeChat(act: WeChatAct): Promise<WeChat> {
    if (!this.target) throw new Error("not connected to core");
    const res = await this.httpFetch(`${this.target.url.replace(/\/+$/, "")}/wechat`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.target.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(act),
    });
    if (res.ok) return (await res.json()) as WeChat;
    const refused = (await res.json().catch(() => null)) as Refused | null;
    if (refused?.code) throw new RefusedError(refused.code, refused.message);
    throw new Error(`HTTP ${res.status}`);
  }

  /** Ends the core and what its members do (`POST /stop`). It is not started again before `reconnectNow`;
   *  what is sent meanwhile waits for that. */
  async stopCore(): Promise<void> {
    if (!this.target || this.store.getConnection().state !== "live") throw new Error("not connected to core");
    this.store.setConnection({ state: "stopping" });
    try {
      const res = await this.httpFetch(`${this.target.url.replace(/\/+$/, "")}/stop`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.target.token}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      // (it may be gone before its answer is here)
      if (this.store.getConnection().state !== "stopping") return;
      this.store.setConnection({ state: "live" });
      this.flushOutbox();
      throw err;
    }
  }

  /** Uploads a file or pasted image (`POST /file?name=…`, up to 100 MB). */
  async uploadFile(file: Blob, name: string): Promise<ContractFile> {
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new RefusedError("invalid", "file exceeds 100 MB");
    }
    if (!this.target) {
      throw new Error("not connected to core");
    }
    const base = this.target.url.replace(/\/+$/, "");
    const res = await this.httpFetch(`${base}/file?name=${encodeURIComponent(name || "file")}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.target.token}` },
      body: file,
    });
    if (!res.ok) {
      let refused: Refused = { code: "invalid", message: `HTTP ${res.status}` };
      try {
        refused = (await res.json()) as Refused;
      } catch {
        // fallback above
      }
      throw new RefusedError(refused.code, refused.message);
    }
    return (await res.json()) as ContractFile;
  }

  /** Sends an interactive act that is NOT persisted to localStorage and rejects with `RefusedError`
   *  on 4xx refusal (while still retrying across a transient disconnect via the in-memory outbox). */
  private async sendImmediate(request: Request): Promise<Did> {
    const did = await this.enqueue(request);
    if (!did) throw new RefusedError("invalid", `${request.do} refused`);
    return did;
  }

  /** Posts a comment optimistically under a post or parent comment. */
  say(post: Id, parent: Id | null, body: string): Promise<Did | null> {
    const key = makeKey();
    const created_at = Date.now();
    this.store.addPendingComment({ key, post, parent, body, created_at, error: null });
    return this.enqueue({ key, do: "say", post, parent, body }, created_at);
  }

  /** Retries a refused request with the same key. */
  retry(key: string): void {
    const entry = this.outbox.get(key);
    if (!entry) return;
    entry.failed = false;
    this.store.setPendingError(key, null);
    this.persistOutbox();
    void this.flushEntry(entry);
  }

  /** Dismisses a refused pending item and removes it from the outbox. */
  dismissFailed(key: string): void {
    const entry = this.outbox.get(key);
    if (entry) {
      for (const r of entry.resolvers) r(null);
      this.outbox.delete(key);
      this.persistOutbox();
    }
    this.store.removePending(key);
  }

  // ---------------------------------------------------------------- persistence

  private hydrateOutbox(): void {
    if (!this.storageKey || !this.storage) return;
    let items: PersistedOutboxItem[] = [];
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (raw) items = JSON.parse(raw) as PersistedOutboxItem[];
    } catch {
      return;
    }
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const req = item?.request;
      if (!req || typeof req.key !== "string" || this.outbox.has(req.key)) continue;
      const created_at = typeof item.created_at === "number" ? item.created_at : Date.now();
      if (req.do === "post") {
        this.store.addPendingPost({ key: req.key, project: req.project, body: req.body, created_at, error: null });
      } else if (req.do === "say") {
        this.store.addPendingComment({
          key: req.key,
          post: req.post,
          parent: req.parent,
          body: req.body,
          created_at,
          error: null,
        });
      } else {
        continue;
      }
      this.outbox.set(req.key, {
        request: req,
        created_at,
        inFlight: false,
        failed: false,
        resolvers: [],
        rejecters: [],
      });
    }
  }

  private persistOutbox(): void {
    if (!this.storageKey || !this.storage) return;
    const list: PersistedOutboxItem[] = [];
    for (const entry of this.outbox.values()) {
      if ((entry.request.do === "post" && entry.request.origin === null) || entry.request.do === "say") {
        list.push({ request: entry.request, created_at: entry.created_at });
      }
    }
    try {
      if (list.length) this.storage.setItem(this.storageKey, JSON.stringify(list));
      else this.storage.removeItem(this.storageKey);
    } catch {
      // ignore quota / storage errors
    }
  }

  // ---------------------------------------------------------------- internals

  private buildWatch(): Watch {
    return {
      db: this.db,
      since: this.since,
      post: this.watchedPost,
      post_since: this.watchedPost !== null ? (this.postSince.get(this.watchedPost) ?? 0) : 0,
      front: isWindowActive(),
    };
  }

  private sendWatch(socket: WebSocket): void {
    const watch = this.buildWatch();
    this.front = watch.front;
    socket.send(JSON.stringify(watch));
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  private armNoticeTimer(): void {
    if (this.noticeTimer !== null) return;
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      if (!this.closed && this.store.getConnection().state !== "live") {
        this.store.setConnection({ showReconnecting: true });
      }
    }, this.noticeDelayMs);
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    let target: CoreTarget;
    try {
      target = await this.resolveTarget();
      this.targetFailures = 0;
    } catch (err) {
      if (this.closed) return;
      this.targetFailures += 1;
      if (this.db !== null && this.targetFailures === 1) {
        // First failure after already syncing (e.g. core restarting or changing version): keep rows
        // intact and show at most the single quiet reconnecting notice.
        this.store.setConnection({ state: "reconnecting", bootError: null });
        this.armNoticeTimer();
      } else {
        // Cold boot failure, or second consecutive failure when a replacement core won't start:
        // expose the reason and Retry while keeping existing rows and pieces on screen.
        const msg = err instanceof Error ? err.message : String(err);
        this.store.setConnection({ state: "offline", showReconnecting: true, bootError: msg });
      }
      this.scheduleReconnect();
      return;
    }
    if (this.closed) return;
    this.setTarget(target);

    const socket = new this.Ws(wsUrl(target.url, target.token));
    this.socket = socket;

    socket.onopen = () => {
      if (this.closed || this.socket !== socket) return;
      this.reconnectAttempt = 0;
      this.targetFailures = 0;
      if (this.noticeTimer !== null) {
        clearTimeout(this.noticeTimer);
        this.noticeTimer = null;
      }
      this.store.setConnection({ state: "live", showReconnecting: false, bootError: null });
      // Drop stale ephemeral `now` lines from before disconnect; core pushes live ones right away.
      this.store.clearNow();
      this.sendWatch(socket);
      this.flushOutbox();
    };

    socket.onmessage = (event) => {
      if (this.closed || this.socket !== socket) return;
      const raw = typeof event.data === "string" ? event.data : String(event.data);
      let push: Push;
      try {
        push = JSON.parse(raw) as Push;
      } catch {
        return;
      }
      if ("sync" in push) {
        const s = push.sync;
        if (s.reset) {
          this.postSince.clear();
          this.cachedPosts.clear();
        }
        this.db = s.db;
        this.since = s.rev;
        if (s.post !== null) {
          this.postSince.set(s.post, s.rev);
          this.touchCachedPost(s.post);
        }
        this.store.applySync(s);
        this.pruneCachedPosts();
        let pruned = false;
        for (const p of s.rows.post) {
          if (this.outbox.delete(p.key)) pruned = true;
        }
        for (const c of s.rows.comment) {
          if (this.outbox.delete(c.key)) pruned = true;
        }
        if (pruned) this.persistOutbox();
      } else if ("now" in push) {
        this.store.applyNow(push.now);
      }
    };

    socket.onerror = () => {
      // `onclose` follows and schedules reconnect.
    };

    socket.onclose = () => {
      if (this.closed || this.socket !== socket) return;
      this.socket = null;
      if (this.store.getConnection().state === "stopping") {
        this.store.clearNow();
        this.store.setConnection({ state: "stopped" });
        return;
      }
      this.store.setConnection({ state: "reconnecting" });
      this.armNoticeTimer();
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    const delay = Math.min(2000, this.baseReconnectMs * Math.pow(2, Math.min(this.reconnectAttempt, 4)));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private enqueue(request: Request, created_at = Date.now()): Promise<Did | null> {
    return new Promise<Did | null>((resolve, reject) => {
      const entry: OutboxEntry = {
        request,
        created_at,
        inFlight: false,
        failed: false,
        resolvers: [resolve],
        rejecters: [reject],
      };
      this.outbox.set(request.key, entry);
      this.persistOutbox();
      if (this.target && this.store.getConnection().state === "live") {
        void this.flushEntry(entry);
      }
    });
  }

  private flushOutbox(): void {
    for (const entry of this.outbox.values()) {
      if (!entry.inFlight && !entry.failed) {
        void this.flushEntry(entry);
      }
    }
  }

  private async flushEntry(entry: OutboxEntry): Promise<void> {
    if (this.closed || entry.inFlight || entry.failed || !this.target) return;
    const { url, token } = this.target;
    entry.inFlight = true;
    try {
      const res = await this.httpFetch(`${url.replace(/\/+$/, "")}/do`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(entry.request),
      });
      if (res.ok) {
        const did = (await res.json()) as Did;
        this.outbox.delete(entry.request.key);
        this.persistOutbox();
        for (const r of entry.resolvers) r(did);
        return;
      }
      if (res.status === 401) {
        // Token changed (e.g. core restarted or replaced by another version): keep pending and reconnect.
        entry.inFlight = false;
        this.setTarget(null);
        if (this.socket) {
          try {
            this.socket.close();
          } catch {
            // ignore
          }
        } else {
          this.scheduleReconnect();
        }
        return;
      }
      // 4xx Refused: requests with a pending row (plain new post / comment) keep their row with error + retry;
      // interactive requests (project, split, join, answer, stop, resume, member, leave) drop from outbox and reject.
      let refused: Refused = { code: "invalid", message: `HTTP ${res.status}` };
      try {
        refused = (await res.json()) as Refused;
      } catch {
        // fallback above
      }
      entry.inFlight = false;
      const hasPendingRow =
        entry.request.do === "say" || (entry.request.do === "post" && entry.request.origin === null);
      if (!hasPendingRow) {
        this.outbox.delete(entry.request.key);
        const err = new RefusedError(refused.code, refused.message);
        for (const reject of entry.rejecters) reject(err);
        entry.resolvers = [];
        entry.rejecters = [];
        return;
      }
      entry.failed = true;
      this.store.setPendingError(entry.request.key, { code: refused.code, message: refused.message });
      for (const r of entry.resolvers) r(null);
      entry.resolvers = [];
      entry.rejecters = [];
    } catch {
      // No answer (network/restart): keep pending and resend once connected again.
      entry.inFlight = false;
    }
  }
}
