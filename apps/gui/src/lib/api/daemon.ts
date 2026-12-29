export type Engine = "claude" | "codex" | "agy";

/** What the app has to know about an engine beyond what the daemon says of it. */
interface EngineFacts {
  name: string;
  /** Its colour in the statistics. */
  color: string;
  /** Its turns say how many tokens they used: without that, 0 means "not reported". */
  reportsTokens: boolean;
  /** What its token counts leave out, said below them. */
  tokensNote: "stats.claudeSubagents" | null;
  /** It says how much of its allowance is used, without a script of the user's. */
  reportsUsage: boolean;
}

/** The one list of engines, in the order they are shown: a new one does not compile until every
 * question is answered for it. */
const FACTS: Record<Engine, EngineFacts> = {
  claude: {
    name: "Claude Code",
    color: "var(--kind-archive)",
    reportsTokens: true,
    tokensNote: "stats.claudeSubagents",
    reportsUsage: false,
  },
  codex: { name: "Codex", color: "var(--good)", reportsTokens: true, tokensNote: null, reportsUsage: true },
  agy: { name: "Antigravity", color: "var(--info)", reportsTokens: false, tokensNote: null, reportsUsage: true },
};

export const ENGINES = (Object.keys(FACTS) as Engine[]).map((id): [Engine, string] => [id, FACTS[id].name]);

/** An engine's facts; one that only a newer daemon knows goes by its id. */
export const engineFacts = (id: string): EngineFacts =>
  (FACTS as Partial<Record<string, EngineFacts>>)[id] ?? {
    name: id,
    color: "var(--violet)",
    reportsTokens: true,
    tokensNote: null,
    reportsUsage: true,
  };

export interface ModelInfo {
  id: string;
  label: string;
  description: string | null;
  default: boolean;
  /** Reasoning efforts this model accepts; empty when the engine has none for it. */
  efforts: string[];
  default_effort: string | null;
}

/** How much of an engine's allowance is used (Codex, Antigravity; #663/#664), per account. */
export interface QuotaSnapshot {
  engine: Engine;
  plan: string | null;
  credits: number | null;
  windows: QuotaWindow[];
  /** It can run no turns now; `limited_until` may be unknown. */
  limited: boolean;
  limited_until: string | null;
  observed_at: string;
  /** From the user's own script (#1077); `error`: why its last run gave nothing (older numbers). */
  script?: boolean;
  error?: DaemonError;
}

/** An error the daemon keeps with something else it says. */
export interface DaemonError {
  code: string | null;
  params: Record<string, unknown>;
  error: string;
}

/** `~/.quattro/settings.json` as the daemon reads it: the engines' usage scripts. */
export interface UsageSettings {
  path: string;
  exists: boolean;
  /** `script`: a path, or a program and its arguments; `every`: seconds. */
  scripts: Partial<Record<Engine, { script: string[]; every: number }>>;
  /** A mistake in the file: what it said before still counts. */
  error: DaemonError | null;
  /** How to write one, in Markdown (only when asked for, not in events). */
  guide?: string;
}

/** A usage window: "5h" or "weekly" (any other label shown as it is), used 0–100 %. */
export interface QuotaWindow {
  /** A model group (Antigravity's "Gemini Models"); null for the engine's main limit. */
  group: string | null;
  window: string;
  /** null: an amount without a total. */
  used_pct: number | null;
  resets_at: string | null;
  /** What a script says beside it. */
  unit?: "tokens" | "usd" | "requests" | "percent";
  used?: number;
  limit?: number;
  remaining?: number;
}

/** What the boss has paused on this computer (GET /api/pause). */
export interface Paused {
  /** Since when everything is. */
  all: string | null;
  projects: { project: number; since: string }[];
  /** The members of paused projects who go on or wake when it ends. */
  waiting: { project: number; members: number }[];
}

export interface RemoteInvite {
  code: string;
  expires_at: string;
}

export interface NearbyHost {
  name: string;
  address: string;
}

/** A device that entered this computer's join code and waits to be allowed. */
export interface RemoteRequest {
  id: number;
  name: string;
  os: string;
  address: string;
  at: string;
}
/** A device paired with this computer. */
interface RemoteDevice {
  id: number;
  name: string;
  os: string;
  paired_at: string;
  last_seen: string | null;
  online: boolean;
}
/** This computer as a host: whether others may use its groups, and who does (GET /api/remote/host). */
export interface RemoteHostStatus {
  enabled: boolean;
  port: number | null;
  /** Where the others reach it, best first. */
  addresses: string[];
  name: string;
  invite: RemoteInvite | null;
  requests: RemoteRequest[];
  devices: RemoteDevice[];
}
type RemoteState = "connecting" | "waiting_approval" | "online" | "offline" | "failed";
/** Another computer whose groups this one uses (GET /api/remote/hosts). */
export interface RemoteHost {
  id: number;
  name: string;
  address: string;
  state: RemoteState;
  since: string;
  /** not_found · code_wrong · code_expired · denied · revoked · unreachable · other_network */
  error: string | null;
}

/** A step of logging in to an IM channel. */
type ImLoginStep = { state: "qr"; svg: string } | { state: "scanned" } | { state: "need_code" };

/** An IM channel as the daemon reports it (crates/quattro/src/im.rs, Status). */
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

/** Where the daemon is and the token its API needs (null: an older daemon that has none). */
export interface Daemon {
  url: string;
  token: string | null;
}

export interface DaemonHealth {
  ok: boolean;
  version: string;
  draining?: boolean;
  waits_for?: string[];
}

export interface HandoverReply {
  ok: boolean;
}

export interface EngineStatus {
  id: Engine;
  available: boolean;
  missing: boolean;
  error: string | null;
}

/** How an engine is started (#673/#674): the program, extra arguments and environment. */
export interface LaunchConfig {
  /** null: the engine's own program, found on PATH. */
  executable: string | null;
  /** Saved as a list; sent as one line, split on blanks ('…' or "…" keep them). */
  args: string[] | string;
  /** A secret's value comes back null (only its name); sending null keeps the saved one. */
  env: { key: string; value: string | null; secret?: boolean }[];
  /** The extra arguments right after the program, before Quattro's (a wrapper's own). */
  args_first?: boolean;
  /** Started through the user's login shell (the program may be an alias or a function there). */
  shell?: boolean;
}

/** The command an engine would run, with member-specific parts as <placeholders>. */
export interface LaunchPreview {
  argv: { value: string; from: "quattro" | "user" | "placeholder" | "shell"; required: boolean }[];
  env: { key: string; value: string; masked: boolean; from: "quattro" | "user" | "daemon" }[];
  cwd: string;
  /** The program as found on PATH; null when not found, or run through the login shell. */
  resolved: string | null;
  /** The folders looked in, when the program was not found. */
  searched?: string[];
  /** The user's login shell, which may run the command (null on Windows). */
  shell: string | null;
  /** Remarks on how the engine starts: a code the app translates, its params, the English text. */
  notes: { code: string; params: Record<string, string>; text: string }[];
}

export interface LaunchPreviewReply {
  preview: LaunchPreview;
}

export interface EngineLaunch {
  config: LaunchConfig;
  preview: LaunchPreview;
  /** After a save: the first line of `<program> --version` (null: it printed none). */
  version?: string | null;
  /** After a save: whether the engine works with the new command (it listed its models). */
  available?: boolean;
  /** After a save: why the engine does not work with it. */
  probe_error?: string | null;
}
