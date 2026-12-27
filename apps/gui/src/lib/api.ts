// Types mirror crates/quattro/src/model.rs; the client wraps the daemon's HTTP API.
import { tDynamic } from "../i18n";
import type {
  Card,
  CardFlag,
  CardStatus,
  Group,
  Member,
  MemberConfig,
  Message,
  Run,
  Shares,
  ThreadWork,
} from "./api/conversations";
import type {
  Daemon,
  DaemonError,
  Engine,
  EngineLaunch,
  EngineStatus,
  ImStatus,
  LaunchConfig,
  LaunchPreview,
  ModelInfo,
  Paused,
  QuotaSnapshot,
  RemoteHost,
  RemoteHostStatus,
  UsageSettings,
} from "./api/daemon";
import type { DaemonEvent } from "./api/events";
import type {
  ChangeRoot,
  DiffText,
  FilePreview,
  Graph,
  LibraryDoc,
  LibraryOp,
  LibraryRead,
  LibrarySearchHit,
  LibraryUndo,
  LibraryVersion,
  Proof,
  TreeEntry,
} from "./api/projectFiles";
import type { StatsRange, TokenStats } from "./api/tokenStats";

export * from "./api/conversations";
export * from "./api/daemon";
export type * from "./api/events";
export type * from "./api/projectFiles";
export type * from "./api/tokenStats";

/** Another computer's groups share the app's group keys with this one's: theirs are negative. */
const HOST_SPAN = 1_000_000;
export const remoteKey = (host: number, id: number) => -(host * HOST_SPAN + id);
/** A project's thread that has not begun: the daemon does not know it yet, so what is asked for it is
 *  answered by its project (groupRef drops the fraction). `n`: 0 for the first, 1 for another beside it … */
export const draftKey = (project: number, n = 0) => project + Math.sign(project) * 2 ** -(n + 1);
/** Where a group key points: this computer (host null) or a paired one, and the id there. */
export function groupRef(key: number): { host: number | null; id: number } {
  if (key >= 0) return { host: null, id: Math.trunc(key) };
  return { host: Math.floor(-key / HOST_SPAN), id: Math.trunc(-key % HOST_SPAN) };
}
/** The key of group `id` as the computer of group `key` numbers it. */
export const sibling = (key: number, id: number) => {
  const { host } = groupRef(key);
  return host === null ? id : remoteKey(host, id);
};
export const isRemote = (key: number) => key < 0;

/** A paired computer's reply or event as the app keys it: every `group_id` becomes the app's key. */
export function relabel<T>(value: T, host: number): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, k === "group_id" && typeof x === "number" ? remoteKey(host, x) : walk(x)]),
    );
  };
  return walk(value) as T;
}
const remoteShares = (shares: Shares[], host: number): Shares[] =>
  shares.map((s) => ({ ...s, threads: [remoteKey(host, s.threads[0]), remoteKey(host, s.threads[1])] }));
/** What a paired computer's thread waits for, by the app's keys (a card's `waiting_on` are cards: they stay). */
const remoteWork = (work: ThreadWork, host: number): ThreadWork => ({
  ...work,
  after: work.after.map((id) => remoteKey(host, id)),
  waiting_on: work.waiting_on.map((id) => remoteKey(host, id)),
});
/** A paired computer's group as the app keys it. */
export const remoteGroup = (g: Group, host: number): Group => ({
  ...g,
  id: remoteKey(host, g.id),
  host,
  ...(g.project !== undefined && { project: remoteKey(host, g.project) }),
  ...(g.shares && { shares: remoteShares(g.shares, host) }),
  ...(g.work && { work: remoteWork(g.work, host) }),
  ...(g.origin && { origin: { ...g.origin, thread: remoteKey(host, g.origin.thread) } }),
});
/** A paired computer's event as the app keys it. */
export function remoteEvent(e: DaemonEvent, host: number): DaemonEvent {
  if (e.kind === "group") return { kind: "group", group: remoteGroup(e.group, host) };
  const event = relabel(e, host);
  if (event.kind === "shares") return { ...event, shares: remoteShares(event.shares, host) };
  if (event.kind === "work") return { ...event, work: remoteWork(event.work, host) };
  return event;
}

export const inTauri = "__TAURI_INTERNALS__" in window;

/** How many runs a member page lists at a time. */
export const RUNS_PAGE = 20;

/** An error's text, in the language in use (keep the error, call this when rendering). A request
 * that never reached the daemon reads as such, not as the browser's "Failed to fetch". */
export const errorText = (e: unknown): string =>
  unreachable(e) ? unreachableError().message : e instanceof Error ? e.message : String(e ?? "");

/**
 * Whether a request failed because the daemon could not be reached (it is restarting, handing over
 * to a new version, or gone): fetch then rejects with a TypeError ("Failed to fetch" in Chromium and
 * WebView2, "NetworkError when attempting to fetch resource." in Firefox, "Load failed" in WebKit).
 */
export const unreachable = (e: unknown): boolean => e instanceof TypeError;

/** A change the daemon could not take because it was unreachable, said in the app's language. */
export const unreachableError = () =>
  new ApiError("daemon_unreachable", {}, "Can't reach the daemon; it is reconnecting. Try again in a moment.");

/** How soon a lost event stream is opened again, at the daemon's current address. */
const RECONNECT_MS = 1_000;

/** A lost connection makes the desktop shell start the daemon again once it has been gone this long
 * (a handover's new daemon is up within seconds, a crashed one never comes back by itself)... */
export const REVIVE_AFTER_MS = 8_000;
/** ...and again at most this often while it stays gone. */
export const REVIVE_EVERY_MS = 15_000;

/** Whether to ask the shell to start the daemon now: lost since `lostAt`, last asked at `lastTry`. */
export const shouldRevive = (lostAt: number | null, lastTry: number | null, now: number): boolean =>
  lostAt !== null && now - lostAt >= REVIVE_AFTER_MS && (lastTry === null || now - lastTry >= REVIVE_EVERY_MS);

/** How long a read waits for the daemon to come back before it gives up (a handover takes seconds). */
const WAIT_FOR_DAEMON_MS = 120_000;

/**
 * An error from the daemon (or the desktop shell). One the app knows by its code is said in the app's
 * language (the errors namespace); others keep the daemon's English text (engine output, internal errors).
 */
export class ApiError extends Error {
  constructor(
    readonly code: string | null,
    readonly params: Record<string, unknown>,
    readonly fallback: string,
    readonly status?: number,
  ) {
    super();
    // said in the language in use whenever it is read: an error kept in state follows a switch
    Object.defineProperty(this, "message", {
      get: () => (this.code && tDynamic(`errors:${this.code}`, this.params)) || this.fallback,
    });
  }

  /** From an error body: `{ error, code?, params? }` as JSON, or plain text. */
  static from(body: string, status?: number): ApiError {
    try {
      const v = JSON.parse(body);
      if (v && typeof v === "object") return new ApiError(v.code ?? null, v.params ?? {}, v.error ?? body, status);
    } catch {
      // plain text
    }
    return new ApiError(null, {}, body, status);
  }
}

/** A kept error's text, in the language in use. */
export const daemonErrorText = (e: DaemonError) => new ApiError(e.code, e.params, e.error).message;

/** The daemon's token as it is now (the desktop shell reads it again from `~/.quattro/token`). */
async function currentToken(): Promise<string | null> {
  if (!inTauri) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string | null>("daemon_token");
}

/** Resolves the daemon, starting it through the desktop shell when needed. */
export async function connect(): Promise<Daemon> {
  if (inTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      return await invoke<Daemon>("ensure_daemon");
    } catch (e) {
      throw ApiError.from(String(e));
    }
  }
  // in a plain browser, ?daemon=PORT&token=TOKEN pick the daemon (used by the UX test environments)
  const q = new URLSearchParams(location.search);
  const port = q.get("daemon");
  const token = q.get("token");
  if (port && /^\d+$/.test(port)) return { url: `http://127.0.0.1:${port}`, token };
  return { url: import.meta.env.VITE_QUATTRO_URL ?? "http://127.0.0.1:47821", token };
}

export class Api {
  constructor(
    /** Changes when a daemon that took over listens on another port (see `locate`). */
    public base: string,
    private token: string | null,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, raw?: Blob, signal?: AbortSignal): Promise<T> {
    const send = () =>
      fetch(this.base + path, {
        method,
        signal,
        headers: {
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
          ...(raw
            ? { "content-type": "application/octet-stream" }
            : body === undefined
              ? {}
              : { "content-type": "application/json" }),
        },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      });
    let res: Response;
    try {
      res = await send();
    } catch (e) {
      if (signal?.aborted || !unreachable(e)) throw e;
      // a change is not sent again: it may have reached the daemon before the connection went;
      // a read waits for the daemon to be back (the title bar says it is reconnecting) and asks again
      if (method !== "GET") throw unreachableError();
      res = await this.whenBack(send, signal);
    }
    if (res.status === 401 && (await this.renewToken())) res = await send();
    const text = await res.text();
    if (!res.ok) throw ApiError.from(text, res.status);
    if (res.headers.get("content-type")?.startsWith("text/plain")) return text as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }

  /** Sends a read again until the daemon answers: after a short pause, then less often, at the
   * daemon's current address (a new daemon may listen elsewhere); gives up after a while. */
  private async whenBack(send: () => Promise<Response>, signal?: AbortSignal): Promise<Response> {
    const until = Date.now() + WAIT_FOR_DAEMON_MS;
    for (let pause = 300; ; pause = Math.min(pause * 2, 3000)) {
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      await new Promise<void>((done, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          done();
        }, pause);
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      await this.locate();
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      try {
        return await send();
      } catch (e) {
        if (signal?.aborted || !unreachable(e)) throw e;
        if (Date.now() > until) throw unreachableError();
      }
    }
  }

  /** After a refusal: takes the daemon's token anew; true when it changed (a daemon of this
   * version took over from an older one, which had none). */
  private async renewToken(): Promise<boolean> {
    const fresh = await currentToken().catch(() => null);
    if (!fresh || fresh === this.token) return false;
    this.token = fresh;
    return true;
  }

  /** Takes the daemon's address and token as the desktop shell gave them. */
  private reach(d: Daemon) {
    this.base = d.url;
    this.token = d.token;
  }

  /** After a lost connection: where the daemon is now and its token, as the desktop shell reads
   * them (a daemon that took over may have had to take another port). */
  private async locate(): Promise<void> {
    if (!inTauri) return;
    const { invoke } = await import("@tauri-apps/api/core");
    const d = await invoke<Daemon>("daemon_address").catch(() => null);
    if (d) this.reach(d);
  }

  /** The daemon is gone: the desktop shell starts it again, as at launch (ensure_daemon: it answers
   * at once if a daemon is up, else starts one and waits for it). */
  private async revive(): Promise<void> {
    if (!inTauri) return;
    const { invoke } = await import("@tauri-apps/api/core");
    const d = await invoke<Daemon>("ensure_daemon").catch(() => null);
    if (d) this.reach(d);
  }

  /** A GET URL that carries the token itself: for EventSource, <img> and links opened elsewhere. */
  private url(path: string) {
    if (!this.token) return this.base + path;
    return `${this.base}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(this.token)}`;
  }

  /** Where a computer's API is reached: this one's own, or a paired one's through the proxy. */
  private root(host: number | null) {
    return host === null ? "/api" : `/api/r/${host}`;
  }

  /** A group's path, on the computer it lives on. */
  private g(key: number, rest = "") {
    const { host, id } = groupRef(key);
    return `${this.root(host)}/groups/${id}${rest}`;
  }

  /** A call about a group: sent to its computer, the reply keyed as the app keys groups. */
  private async gcall<T>(method: string, key: number, rest: string, body?: unknown, raw?: Blob): Promise<T> {
    const { host } = groupRef(key);
    const v = await this.call<T>(method, this.g(key, rest), body, raw);
    return host === null ? v : relabel(v, host);
  }

  /** This computer's groups, or a paired computer's (keyed for the app). */
  groups = async (host: number | null = null, unreadLimit = 0) => {
    const query = `?threads=true${unreadLimit ? `&unread_limit=${unreadLimit}` : ""}`;
    const list = await this.call<Group[]>("GET", `${this.root(host)}/groups${query}`);
    return host === null ? list : list.map((g) => remoteGroup(g, host));
  };
  /** Its version, and whether it is handing over to a newer daemon (after an update). */
  health = () =>
    this.call<{ ok: boolean; version: string; draining?: boolean; waits_for?: string[] }>("GET", "/api/health");
  /** An update that waits for turns at work: they stop at the next safe point and go on after it. */
  switchNow = () => this.call<{ ok: boolean }>("POST", "/api/handover/now");
  paused = () => this.call<Paused>("GET", "/api/pause");
  /** Ends the pause of a project (its main group) or of everything (null). */
  goOn = (project: number | null) =>
    this.call<Paused>("DELETE", `/api/pause${project === null ? "" : `?project=${project}`}`);
  /** Which engines a computer can run (this one, or a paired one for its groups). */
  /** `refresh`: the daemon probes every engine first (a failure is otherwise kept for a while). */
  engines = (host: number | null = null, refresh = false) =>
    this.call<EngineStatus[]>("GET", `${this.root(host)}/engines${refresh ? "?refresh=1" : ""}`);
  /** How an engine is started, and the command that makes (#673). */
  launch = (engine: Engine) => this.call<EngineLaunch>("GET", `/api/engines/${engine}/launch`);
  /** Saves it after a check run of the program (`--version`). */
  saveLaunch = (engine: Engine, config: LaunchConfig) =>
    this.call<EngineLaunch>("PUT", `/api/engines/${engine}/launch`, config);
  /** The command an unsaved config would make (nothing checked, nothing saved). */
  previewLaunch = (engine: Engine, config: LaunchConfig) =>
    this.call<{ preview: LaunchPreview }>("POST", `/api/engines/${engine}/launch/preview`, config);
  /** Decisions still waiting on the boss, oldest first. */
  asks = (id: number) => this.gcall<Message[]>("GET", id, "/asks");
  changes = (id: number, fresh = false) =>
    this.gcall<{
      roots: ChangeRoot[];
      stale?: boolean;
      roots_hidden?: number;
      partial?: boolean;
    }>("GET", id, `/changes${fresh ? "?fresh=true" : ""}`);
  diff = (id: number, root: string, what: string, file?: string) =>
    this.gcall<DiffText>("GET", id, `/diff?${new URLSearchParams({ root, what, ...(file ? { file } : {}) })}`);
  graph = (id: number, opts: { root?: string; limit?: number; before?: string } = {}) => {
    const q = new URLSearchParams();
    if (opts.root) q.set("root", opts.root);
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.before) q.set("before", opts.before);
    const qs = q.toString();
    return this.gcall<Graph>("GET", id, `/graph${qs ? `?${qs}` : ""}`);
  };
  /** Where an attachment's bytes are served (image previews, opening it in a browser). */
  attachmentUrl = (id: number, path: string) => this.url(this.g(id, `/attachments?${new URLSearchParams({ path })}`));
  /** An attachment by its stored name (`attachment:<name>` in a message). */
  attachmentNamed = (id: number, name: string) => this.url(this.g(id, `/attachments?${new URLSearchParams({ name })}`));
  /** Where a file of the group's folder is served as it is (a paired computer's file reaches this
   *  one only through the local daemon; see openDownload). */
  fileUrl = (id: number, path: string) => this.url(this.g(id, `/file?${new URLSearchParams({ path, raw: "1" })}`));
  /** The latest proof of each card that has one (an older daemon has no such list: it fails). */
  facts = (id: number) => this.gcall<Proof[]>("GET", id, "/facts");
  tree = (id: number, path = "") => this.gcall<TreeEntry[]>("GET", id, `/tree?${new URLSearchParams({ path })}`);
  file = (id: number, path: string) => this.gcall<FilePreview>("GET", id, `/file?${new URLSearchParams({ path })}`);
  /** The members of main and of every open thread of a project (each with its `group_id`). */
  office = (project: number) => this.gcall<Member[]>("GET", project, "/office");
  cards = (id: number) => this.gcall<Card[]>("GET", id, "/cards?light=true");
  members = (id: number) => this.gcall<Member[]>("GET", id, "/members");
  conversation = async (id: number, combined: boolean) => {
    type Detail = { group: Group; members: Member[]; cards: Card[]; messages?: Message[]; asks?: Message[] };
    const parseDetail = async () => {
      const result = await this.gcall<Detail>(
        "GET",
        id,
        combined ? "?conversation=true&asides=true&light=true" : "?light=true",
      );
      const { host } = groupRef(id);
      return host === null ? result : { ...result, group: remoteGroup(result.group, host) };
    };
    const detail = parseDetail();
    if (combined) {
      const result = await detail;
      if (result.messages && result.asks) return { ...result, messages: result.messages, asks: result.asks };
      // A paired daemon may have changed version since its groups were listed.
    }
    const [result, messages, asks] = await Promise.all([detail, this.messages(id), this.asks(id)]);
    return { ...result, messages, asks };
  };
  createGroup = (name: string, cwd: string, lead: MemberConfig) =>
    this.call<Group>("POST", "/api/groups", { name, cwd, lead });
  /** Begins a thread of a project with the boss's first words there; `from`: split off another chat of it. */
  beginThread = async (project: number, text: string, attachments: string[], from?: Group["origin"]) => {
    const { host } = groupRef(project);
    const begun = await this.gcall<{ group: Group; message: Message }>("POST", project, "/threads", {
      text,
      attachments,
      ...(from && { from: { thread: groupRef(from.thread).id, message: from.message } }),
    });
    return host === null ? begun : { ...begun, group: remoteGroup(begun.group, host) };
  };
  /** Closes a thread or opens it again. With something unfinished in it closing is refused
   *  (`thread_unfinished`, with what) unless `force`. */
  closeThread = async (id: number, closed: boolean, force = false) => {
    const { host } = groupRef(id);
    const group = await this.gcall<Group>("POST", id, "/closed", { closed, force });
    return host === null ? group : remoteGroup(group, host);
  };
  /** Switches a project to threads that are tasks, or back: nothing is lost either way. */
  /** A thread's goal, its owner (a member's name; they are told), or the threads it waits on (all of
   *  them, ids as the daemon has them). */
  updateWork = async (thread: number, patch: { goal?: string; owner?: string; after?: number[] }) => {
    const { host } = groupRef(thread);
    const work = await this.gcall<ThreadWork>("PATCH", thread, "/work", patch);
    return host === null ? work : remoteWork(work, host);
  };
  /** Moves a message of the boss's to another thread of the project (`to`), or into a new one it begins.
   *  There its owner is woken; here the message stays with `meta.moved_to`. */
  moveMessage = async (id: number, message: number, to: { thread: number } | { title?: string }) => {
    const { host } = groupRef(id);
    const moved = await this.gcall<{ group: Group; message: Message }>("POST", id, `/messages/${message}/move`, to);
    return host === null ? moved : { ...moved, group: remoteGroup(moved.group, host) };
  };
  /** Takes such a move back (`id`, `message`: where it was first said): the thread is told to leave it, and
   *  one that began with it and has nothing else is closed. */
  undoMove = (id: number, message: number) => this.gcall<Message>("DELETE", id, `/messages/${message}/move`);
  /** The message is for the front desk itself (`meta.where`): it is woken with it again. */
  stayHere = (id: number, message: number) => this.gcall<Message>("DELETE", id, `/messages/${message}/where`);
  updateGroup = async (id: number, patch: Partial<Pick<Group, "title" | "name" | "cwd" | "im_channel">>) => {
    const { host } = groupRef(id);
    const group = await this.gcall<Group>("PATCH", id, "", patch);
    return host === null ? group : remoteGroup(group, host);
  };

  /** IM channels: their state, logging in and out, the language they speak in. */
  im = () => this.call<ImStatus[]>("GET", "/api/im");
  /** The engines' allowances; `refresh` asks the engines now (up to ~30 s). */
  /** The engines' usage scripts, as the settings file names them. */
  usageSettings = () => this.call<UsageSettings>("GET", "/api/usage");
  /** Token usage across all projects on this computer, grouped by local time, engine, model and thread. */
  tokenStats = (range: StatsRange, signal?: AbortSignal) =>
    this.call<TokenStats>("GET", `/api/stats/tokens?range=${encodeURIComponent(range)}`, undefined, undefined, signal);
  /** Runs the engine's script now. */
  checkUsage = (engine: Engine) => this.call<QuotaSnapshot>("POST", `/api/usage/${engine}/check`);
  quota = (refresh = false) => this.call<QuotaSnapshot[]>("GET", `/api/quota${refresh ? "?refresh=1" : ""}`);
  imLogin = (id: string) => this.call("POST", `/api/im/${id}/login`);
  imCode = (id: string, code: string) => this.call("POST", `/api/im/${id}/code`, { code });
  imCancel = (id: string) => this.call("POST", `/api/im/${id}/cancel`);
  imLogout = (id: string) => this.call("POST", `/api/im/${id}/logout`);
  imLang = (id: string, lang: string) => this.call("PATCH", `/api/im/${id}`, { lang });
  deleteGroup = (id: number) => this.gcall("DELETE", id, "");

  /** A page of the group's messages: the newest ones between `after` and `before`; with `card`, only
   *  those that may name that card (an older daemon ignores it: the caller checks each message). */
  /** `q`: a search, the chat messages whose text or sender has these words (a daemon before 0.1.49
   *  ignores it and gives the newest messages: the caller checks the words itself). `sender`: exact
   *  sender name filter (a daemon before #836 ignores it: the caller filters as well). */
  messages = (
    id: number,
    opts: { after?: number; before?: number; limit?: number; card?: number; q?: string; sender?: string } = {},
  ) => {
    const q = new URLSearchParams();
    if (opts.q) q.set("q", opts.q);
    if (opts.sender) q.set("sender", opts.sender);
    if (opts.card) q.set("card", String(opts.card));
    if (opts.after) q.set("after", String(opts.after));
    if (opts.before) q.set("before", String(opts.before));
    // the words said while working between them, over the limit (a search is for messages only)
    if (!opts.q && !opts.card) q.set("asides", "true");
    q.set("limit", String(opts.limit ?? 200));
    return this.gcall<Message[]>("GET", id, `/messages?${q}`);
  };
  /** `choice`: the boss picks that option of the decision in `reply_to` (text may be empty). */
  post = (
    id: number,
    text: string,
    extra: { reply_to?: number | null; attachments?: string[]; choice?: string } = {},
  ) => this.gcall<Message>("POST", id, "/messages", { text, ...extra });
  async upload(id: number, file: File, progress: (percent: number) => void, signal: AbortSignal) {
    const path = this.g(id, `/attachments?name=${encodeURIComponent(file.name || "pasted.png")}`);
    const send = () =>
      new Promise<XMLHttpRequest>((resolve, reject) => {
        signal.throwIfAborted();
        const xhr = new XMLHttpRequest();
        const abort = () => xhr.abort();
        xhr.open("POST", this.base + path);
        if (this.token) xhr.setRequestHeader("authorization", `Bearer ${this.token}`);
        xhr.setRequestHeader("content-type", "application/octet-stream");
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable && e.total) progress(Math.floor((100 * e.loaded) / e.total));
        };
        xhr.onload = () => resolve(xhr);
        xhr.onerror = () => reject(new ApiError("upload_connection", {}, "The upload connection was interrupted."));
        xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
        xhr.onloadend = () => signal.removeEventListener("abort", abort);
        signal.addEventListener("abort", abort);
        xhr.send(file);
      });
    let res = await send();
    if (res.status === 401 && (await this.renewToken())) {
      progress(0);
      res = await send();
    }
    if (res.status < 200 || res.status >= 300) throw ApiError.from(res.responseText || `HTTP ${res.status}`);
    return JSON.parse(res.responseText) as { path: string; size: number };
  }

  recruit = (id: number, name: string, cfg: MemberConfig) =>
    this.gcall<Member>("POST", id, "/members", { name, by: "boss", ...cfg });
  configure = (id: number, name: string, cfg: MemberConfig) =>
    this.gcall<Member>("PATCH", id, `/members/${encodeURIComponent(name)}`, cfg);
  /** Free names, and what speaks against `like` (`except`: the member being renamed). */
  names = (id: number, like = "", except = "") =>
    this.gcall<{ suggested: string[]; alike: string | null; model: boolean }>(
      "GET",
      id,
      `/names?${new URLSearchParams({ like, ...(except ? { except } : {}) })}`,
    );
  memberAction = (id: number, name: string, action: "stop" | "retry" | "reset") =>
    this.gcall<Member>("POST", id, `/members/${encodeURIComponent(name)}/${action}`);
  dismiss = (id: number, name: string) => this.gcall("DELETE", id, `/members/${encodeURIComponent(name)}?by=boss`);

  createCard = (
    id: number,
    card: { title: string; body?: string; assignee?: string; parent?: number; after?: number[] },
  ) => this.gcall<Card>("POST", id, "/cards", card);

  /** One card, whole. */
  card = (id: number, cardId: number) => this.gcall<Card>("GET", id, `/cards/${cardId}`);
  updateCard = (
    id: number,
    cardId: number,
    patch: { title?: string; body?: string; status?: CardStatus; flags?: CardFlag[]; assignee?: string },
  ) => this.gcall<Card>("PATCH", id, `/cards/${cardId}`, patch);

  /** One run (a message's `run_id`). */
  run = (groupId: number, runId: number) => this.call<Run>("GET", `${this.root(groupRef(groupId).host)}/runs/${runId}`);
  /** A member's runs, newest first: the latest `RUNS_PAGE`, or those before run `before`. */
  runs = (id: number, member?: string, before?: number, limit = RUNS_PAGE) =>
    this.gcall<Run[]>(
      "GET",
      id,
      `/runs?limit=${limit}${member ? `&member=${encodeURIComponent(member)}` : ""}${before ? `&before=${before}` : ""}`,
    );
  /** The lines of a run's log that end where `before` starts (a byte offset): "earlier output". */
  runLogBefore = (groupId: number, runId: number, before: number, lines = 400) =>
    this.call<{ text: string; before: number; end: number }>(
      "GET",
      `${this.root(groupRef(groupId).host)}/runs/${runId}/log?page=1&lines=${lines}&before=${before}`,
    );
  /** The last `lines` lines of a run's log (runs are numbered per computer: the group says which). */
  runLog = (groupId: number, runId: number, lines = 400) =>
    this.call<string>("GET", `${this.root(groupRef(groupId).host)}/runs/${runId}/log?lines=${lines}`);
  /** Raw appended bytes decoded as UTF-8, or a bounded text tail from an older daemon. */
  runLogTail = (groupId: number, runId: number, after: number, lines = 400) =>
    this.call<{ text: string; before: number; end: number } | string>(
      "GET",
      `${this.root(groupRef(groupId).host)}/runs/${runId}/log?lines=${lines}&after=${after}`,
    );
  models = (engine: Engine, refresh = false, host: number | null = null) =>
    this.call<ModelInfo[]>("GET", `${this.root(host)}/engines/${engine}/models${refresh ? "?refresh=true" : ""}`);

  /** The group's library: its documents, search, one read, its bytes, writing (`put` either way, `add`
   *  only a new name), removing, earlier versions and restoring one. The boss writes as `boss`. */
  library = (id: number) => this.gcall<LibraryDoc[]>("GET", id, "/library");
  librarySearch = (id: number, q: string) =>
    this.gcall<LibrarySearchHit[]>("GET", id, `/library/search?${new URLSearchParams({ q })}`);
  libraryDoc = (id: number, name: string) =>
    this.gcall<LibraryRead>("GET", id, `/library/doc?${new URLSearchParams({ name })}`);
  libraryRawUrl = (id: number, name: string) =>
    this.url(this.g(id, `/library/doc?${new URLSearchParams({ name, raw: "1" })}`));
  libraryWrite = (id: number, name: string, body: Blob | null, opts: { mode: "put" | "add"; summary?: string }) => {
    if (body && body.size > 64 * 1024 * 1024) {
      return Promise.reject(new ApiError("library_too_large", {}, "Library files can be up to 64 MiB."));
    }
    const q = new URLSearchParams({ name, mode: opts.mode });
    if (opts.summary !== undefined) q.set("summary", opts.summary);
    // no body: only the summary changes
    if (!body) q.set("keep", "1");
    return this.gcall<LibraryDoc>("POST", id, `/library/doc?${q}`, undefined, body ?? new Blob([]));
  };
  libraryRemove = (id: number, name: string) =>
    this.gcall<LibraryDoc>("DELETE", id, `/library/doc?${new URLSearchParams({ name })}`);
  /** Moves, renames or removes documents all at once (all or nothing); posting `undo` back reverses it. */
  libraryBatch = (id: number, batch: { ops: LibraryOp[] } | LibraryUndo) =>
    this.gcall<{ undo: LibraryUndo }>("POST", id, "/library/batch", batch);
  libraryVersions = (id: number, name: string) =>
    this.gcall<LibraryVersion[]>("GET", id, `/library/versions?${new URLSearchParams({ name })}`);
  libraryRestore = (id: number, name: string, version: string) =>
    this.gcall<LibraryDoc>("POST", id, `/library/restore?${new URLSearchParams({ name, version })}`);

  /** Remote control, this computer as host: the switch, a join code, requests, paired devices. */
  remoteHost = () => this.call<RemoteHostStatus>("GET", "/api/remote/host");
  setRemoteHost = (enabled: boolean) => this.call<RemoteHostStatus>("PATCH", "/api/remote/host", { enabled });
  remoteInvite = () => this.call<{ code: string; expires_at: string }>("POST", "/api/remote/host/invite");
  remoteDecide = (id: number, allow: boolean) =>
    this.call("POST", `/api/remote/host/requests/${id}/${allow ? "allow" : "deny"}`);
  remoteRevoke = (id: number) => this.call("DELETE", `/api/remote/host/devices/${id}`);
  /** Remote control, this computer as guest: the computers it uses, nearby ones, pairing, forgetting. */
  remoteHosts = () => this.call<RemoteHost[]>("GET", "/api/remote/hosts");
  remoteNearby = () => this.call<{ name: string; address: string }[]>("GET", "/api/remote/nearby");
  remoteAdd = (code: string, address?: string) =>
    this.call<RemoteHost>("POST", "/api/remote/hosts", { code, ...(address ? { address } : {}) });
  remoteForget = (id: number) => this.call("DELETE", `/api/remote/hosts/${id}`);

  events(onEvent: (e: DaemonEvent) => void, onState: (connected: boolean) => void): () => void {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    // since when the connection is lost, and when the shell was last asked to start the daemon
    let lostAt: number | null = null;
    let lastTry: number | null = null;
    // the app reconnects by itself rather than leave it to EventSource: WebView2 reports a lost
    // stream once, then retries the same address quietly forever, so a daemon that came back on
    // another port (a handover's new daemon may have to) would never be found
    const reconnect = async () => {
      if (shouldRevive(lostAt, lastTry, Date.now())) {
        // still gone: a daemon that died is not coming back by itself
        lastTry = Date.now();
        await this.revive();
      } else {
        await this.locate();
      }
      if (!closed) open();
    };
    const open = () => {
      const source = new EventSource(this.url("/api/events?threads=true"));
      es = source;
      source.onopen = () => {
        lostAt = lastTry = null;
        onState(true);
      };
      source.onerror = () => {
        source.close();
        if (closed || es !== source) return;
        es = null;
        onState(false);
        lostAt ??= Date.now();
        retry = setTimeout(() => void reconnect(), RECONNECT_MS);
      };
      source.onmessage = (m) => {
        if (!m.data) return;
        try {
          onEvent(JSON.parse(m.data));
        } catch {
          /* ignore malformed SSE frame */
        }
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      es?.close();
    };
  }
}
