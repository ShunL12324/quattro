// Types mirror crates/quattro/src/model.rs; the client wraps the daemon's HTTP API.
import { tDynamic } from "../i18n";

export type Engine = "claude" | "codex" | "agy";
export const ENGINES: [Engine, string][] = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["agy", "Antigravity"],
];
export const STATUSES = ["todo", "doing", "done"] as const;
export type CardStatus = (typeof STATUSES)[number];
export type CardFlag = "blocked" | "needs";

export interface Group {
  id: number;
  name: string;
  cwd: string;
  chain_budget: number;
  chain_used: number;
  paused: boolean;
  /** The IM channel the group is on ("wechat"); at most one per group. */
  im_channel?: string | null;
  created_at: string;
  /** Only in the list response: newest message id, and how many messages wait on the boss. */
  last_message_id?: number;
  /** newest message mentioning @boss (rail "@" badge while unread) */
  last_mention_id?: number;
  waiting?: number;
}

export interface Member {
  id: number;
  group_id: number;
  name: string;
  role: string;
  engine: Engine;
  model: string | null;
  effort: string | null;
  instructions: string;
  is_lead: boolean;
  session_id: string | null;
  status: "idle" | "working" | "error" | "stopped";
  activity: string;
  cursor: number;
  created_at: string;
}

export interface Message {
  id: number;
  group_id: number;
  sender: string;
  text: string;
  mentions: string[];
  /** ask = a decision request to the boss (`quattro ask`), shown under 待你决定 until answered */
  kind: "chat" | "system" | "ask";
  reply_to: number | null;
  attachments: string[];
  /**
   * A system notice's code and values (lib/notice.ts); on a boss message written on an IM channel,
   * `via` (and `voice` for a transcript); on a message the lead pushed to the boss's IM, `im`.
   */
  meta?: {
    code?: string;
    params?: Record<string, unknown>;
    via?: string;
    voice?: boolean;
    im?: string;
  } | null;
  created_at: string;
}

export interface Card {
  id: number;
  group_id: number;
  title: string;
  body: string;
  status: CardStatus;
  flags: CardFlag[];
  assignee: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  /** The card this one is a subtask of (one level only). A parent's status is derived from its subtasks. */
  parent?: number | null;
  /** Its subtasks, ascending. */
  children?: number[];
  /** Cards it waits on (all of them). */
  after?: number[];
  /** Of those, the ones not done yet: it can start when this is empty. */
  waiting_on?: number[];
  /** Cards that wait on this one. */
  unblocks?: number[];
}

export interface Run {
  id: number;
  group_id: number;
  member_id: number;
  member: string;
  engine: Engine;
  started_at: string;
  ended_at: string | null;
  status: "running" | "ok" | "failed" | "stopped";
  error: string | null;
  log_path: string;
  /** Steps taken so far (each tool call is one). */
  steps: number;
  /** Files its steps changed: absolute paths with `/`, in the order first changed; the member's own
   *  scratch folder left out. */
  files: string[];
}

export interface ModelInfo {
  id: string;
  label: string;
  description: string | null;
  default: boolean;
  /** Reasoning efforts this model accepts; empty when the engine has none for it. */
  efforts: string[];
  default_effort: string | null;
}

export type DaemonEvent =
  | { kind: "group"; group: Group }
  | { kind: "group_removed"; group_id: number }
  | { kind: "message"; group_id: number; message: Message }
  | { kind: "member"; group_id: number; member: Member }
  | { kind: "member_removed"; group_id: number; name: string }
  | { kind: "card"; group_id: number; card: Card }
  | { kind: "run"; group_id: number; run: Run }
  /** The daemon is handing over to a newer one: running turns finish, nothing new starts. */
  | { kind: "draining" }
  /** An IM channel changed (login, push window, groups on it). */
  | { kind: "im"; channels: ImStatus[] };

/** A step of logging in to an IM channel. */
export type ImLoginStep = { state: "qr"; svg: string } | { state: "scanned" } | { state: "need_code" };

/** An IM channel as the daemon reports it (crates/quattro/src/im/mod.rs, Status). */
export interface ImStatus {
  id: string;
  name: string;
  logged_in: boolean;
  /** The login expired: scan again. */
  stale: boolean;
  /** The boss has written within the window, so pushes go out. */
  window_open: boolean;
  /** When the window closes (epoch ms). */
  window_ends_at: number | null;
  sent: number;
  budget: number | null;
  /** Pushes held until the boss writes again. */
  held: number;
  /** The group the boss writes to from the channel. */
  focus: number | null;
  groups: number[];
  lang: string;
  /** A login in progress, or the last one's error. */
  login: { step: ImLoginStep | null; error: string | null; active: boolean } | null;
}

export interface MemberConfig {
  role?: string;
  engine?: Engine;
  model?: string;
  effort?: string;
  instructions?: string;
}

export const inTauri = "__TAURI_INTERNALS__" in window;

/** An error's text, in the language in use (keep the error, call this when rendering). */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e ?? ""));

/**
 * An error from the daemon (or the desktop shell). One the app knows by its code is said in the app's
 * language (the errors namespace); others keep the daemon's English text (engine output, internal errors).
 */
export class ApiError extends Error {
  constructor(
    readonly code: string | null,
    readonly params: Record<string, unknown>,
    readonly fallback: string,
  ) {
    super();
    // said in the language in use whenever it is read: an error kept in state follows a switch
    Object.defineProperty(this, "message", {
      get: () => (this.code && tDynamic(`errors:${this.code}`, this.params)) || this.fallback,
    });
  }

  /** From an error body: `{ error, code?, params? }` as JSON, or plain text. */
  static from(body: string): ApiError {
    try {
      const v = JSON.parse(body);
      if (v && typeof v === "object") return new ApiError(v.code ?? null, v.params ?? {}, v.error ?? body);
    } catch {
      // plain text
    }
    return new ApiError(null, {}, body);
  }
}

/** Where the daemon is and the token its API needs (null: an older daemon that has none). */
export interface Daemon {
  url: string;
  token: string | null;
}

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

export interface EngineStatus {
  id: Engine;
  available: boolean;
  missing: boolean;
  error: string | null;
}

/** One repository under a group's directory (see the daemon's changes.rs). */
export interface ChangeRoot {
  path: string;
  name: string;
  kind: "repo" | "nested" | "submodule" | "worktree";
  branch: string;
  base: string | null;
  files: { path: string; status: string }[];
  ahead: Commit[];
  recent: Commit[];
}
export interface Commit {
  sha: string;
  subject: string;
  when: string;
  /** ISO 8601 commit time (shown relative, in the app's language); older daemons send only `when`. */
  committed_at?: string;
}
/** One entry of a folder in the group's directory (the 文件 tab's tree). */
export interface TreeEntry {
  name: string;
  /** Relative to the group's directory, with `/`. */
  path: string;
  dir: boolean;
  size: number | null;
}
/** A file of the group's directory: `text` is null when it is too large or not text. */
export interface FilePreview {
  path: string;
  size: number;
  text: string | null;
}

export class Api {
  constructor(
    readonly base: string,
    private token: string | null,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, raw?: Blob): Promise<T> {
    const send = () =>
      fetch(this.base + path, {
        method,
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
    let res = await send();
    if (res.status === 401 && (await this.renewToken())) res = await send();
    const text = await res.text();
    if (!res.ok) throw ApiError.from(text);
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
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

  /** A GET URL that carries the token itself: for EventSource, <img> and links opened elsewhere. */
  private url(path: string) {
    if (!this.token) return this.base + path;
    return `${this.base}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(this.token)}`;
  }

  private g(id: number, rest = "") {
    return `/api/groups/${id}${rest}`;
  }

  groups = () => this.call<Group[]>("GET", "/api/groups");
  /** Its version, and whether it is handing over to a newer daemon (after an update). */
  health = () => this.call<{ ok: boolean; version: string; draining?: boolean }>("GET", "/api/health");
  /** Decisions still waiting on the boss, oldest first. */
  /** Which engines this machine can run. */
  engines = () => this.call<EngineStatus[]>("GET", "/api/engines");
  asks = (id: number) => this.call<Message[]>("GET", `/api/groups/${id}/asks`);
  changes = (id: number, fresh = false) =>
    this.call<{ roots: ChangeRoot[]; stale?: boolean }>(
      "GET",
      `/api/groups/${id}/changes${fresh ? "?fresh=true" : ""}`,
    );
  diff = (id: number, root: string, what: string, file?: string) =>
    this.call<{ text: string }>(
      "GET",
      `/api/groups/${id}/diff?${new URLSearchParams({ root, what, ...(file ? { file } : {}) })}`,
    );
  /** Where an attachment's bytes are served (image previews, opening it in a browser). */
  attachmentUrl = (id: number, path: string) =>
    this.url(`/api/groups/${id}/attachments?${new URLSearchParams({ path })}`);
  /** An attachment by its stored name (`attachment:<name>` in a message). */
  attachmentNamed = (id: number, name: string) =>
    this.url(`/api/groups/${id}/attachments?${new URLSearchParams({ name })}`);
  tree = (id: number, path = "") =>
    this.call<TreeEntry[]>("GET", `/api/groups/${id}/tree?${new URLSearchParams({ path })}`);
  file = (id: number, path: string) =>
    this.call<FilePreview>("GET", `/api/groups/${id}/file?${new URLSearchParams({ path })}`);
  group = (id: number) => this.call<{ group: Group; members: Member[]; cards: Card[] }>("GET", this.g(id));
  createGroup = (name: string, cwd: string, lead: MemberConfig) =>
    this.call<Group>("POST", "/api/groups", { name, cwd, lead });
  updateGroup = (id: number, patch: Partial<Pick<Group, "name" | "cwd" | "chain_budget" | "im_channel">>) =>
    this.call<Group>("PATCH", this.g(id), patch);

  /** IM channels: their state, logging in and out, the language they speak in. */
  im = () => this.call<ImStatus[]>("GET", "/api/im");
  imLogin = (id: string) => this.call("POST", `/api/im/${id}/login`);
  imCode = (id: string, code: string) => this.call("POST", `/api/im/${id}/code`, { code });
  imCancel = (id: string) => this.call("POST", `/api/im/${id}/cancel`);
  imLogout = (id: string) => this.call("POST", `/api/im/${id}/logout`);
  imLang = (id: string, lang: string) => this.call("PATCH", `/api/im/${id}`, { lang });
  deleteGroup = (id: number) => this.call("DELETE", this.g(id));

  messages = (id: number, opts: { after?: number; before?: number; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (opts.after) q.set("after", String(opts.after));
    if (opts.before) q.set("before", String(opts.before));
    q.set("limit", String(opts.limit ?? 200));
    return this.call<Message[]>("GET", this.g(id, `/messages?${q}`));
  };
  post = (id: number, text: string, extra: { reply_to?: number | null; attachments?: string[] } = {}) =>
    this.call<Message>("POST", this.g(id, "/messages"), { text, ...extra });
  upload = (id: number, file: File) =>
    this.call<{ path: string; size: number }>(
      "POST",
      this.g(id, `/attachments?name=${encodeURIComponent(file.name || "pasted.png")}`),
      undefined,
      file,
    );

  recruit = (id: number, name: string, cfg: MemberConfig) =>
    this.call<Member>("POST", this.g(id, "/members"), { name, by: "boss", ...cfg });
  configure = (id: number, name: string, cfg: MemberConfig) =>
    this.call<Member>("PATCH", this.g(id, `/members/${encodeURIComponent(name)}`), cfg);
  memberAction = (id: number, name: string, action: "stop" | "retry" | "reset") =>
    this.call<Member>("POST", this.g(id, `/members/${encodeURIComponent(name)}/${action}`));
  dismiss = (id: number, name: string) =>
    this.call("DELETE", this.g(id, `/members/${encodeURIComponent(name)}?by=boss`));

  updateCard = (
    id: number,
    cardId: number,
    patch: { title?: string; body?: string; status?: CardStatus; flags?: CardFlag[]; assignee?: string },
  ) => this.call<Card>("PATCH", this.g(id, `/cards/${cardId}`), patch);

  runs = (id: number, member?: string) =>
    this.call<Run[]>("GET", this.g(id, `/runs?limit=20${member ? `&member=${encodeURIComponent(member)}` : ""}`));
  /** The last `lines` lines of a run's log. */
  runLog = (runId: number, lines = 400) => this.call<string>("GET", `/api/runs/${runId}/log?lines=${lines}`);
  models = (engine: Engine, refresh = false) =>
    this.call<ModelInfo[]>("GET", `/api/engines/${engine}/models${refresh ? "?refresh=true" : ""}`);

  events(onEvent: (e: DaemonEvent) => void, onState: (connected: boolean) => void): () => void {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const open = () => {
      es = new EventSource(this.url("/api/events"));
      es.onopen = () => onState(true);
      es.onerror = () => {
        onState(false);
        // a lost connection is retried by EventSource itself; a refusal (such as a 401 from a
        // daemon that took over with a token) closes it for good, so open it again, token renewed
        if (es?.readyState !== EventSource.CLOSED) return;
        es = null;
        retry = setTimeout(() => {
          if (!closed) void this.renewToken().finally(() => !closed && open());
        }, 1000);
      };
      es.onmessage = (m) => {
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
