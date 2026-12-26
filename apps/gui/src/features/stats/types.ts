// Token usage statistics data contract (GET /api/stats/tokens?range=today|7d|30d|all).
// Shared between the made-up source (#card-1310) and the daemon's real answer (#card-1311).

export type StatsRange = "today" | "7d" | "30d" | "all";
export type StatsBucket = "hour" | "day" | "week";

export interface Usage {
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
}

export interface EngineStats {
  engine: string;
  total: Usage;
  turns: number;
  unreported: number;
  series: Usage[];
}

export interface ModelStats {
  engine: string;
  model: string | null;
  total: Usage;
}

export interface ThreadEngineStats {
  engine: string;
  total: Usage;
}

export interface ThreadStats {
  group_id: number;
  project_id: number;
  project: string;
  title: string | null;
  closed: boolean;
  total: Usage;
  engines: ThreadEngineStats[];
  unreported: number;
}

export interface TokenStats {
  range: StatsRange;
  from: string;
  to: string;
  bucket: StatsBucket;
  total: Usage;
  turns: number;
  unreported: number;
  buckets: string[];
  engines: EngineStats[];
  models: ModelStats[];
  threads: ThreadStats[];
  first: string | null;
  models_since: string | null;
}

export type StatsState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; data: TokenStats };

export type StatsPreset = "much" | "little" | "empty" | "loading" | "error";
