import type { TokenStats } from "../../lib/api";

export type StatsState =
  | { kind: "loading" }
  | { kind: "unsupported" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: TokenStats; refreshing: boolean };
