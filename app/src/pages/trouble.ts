// What an engine's own words about a failure mean, sorted into the few kinds the boss can tell apart.
import type { Engine } from "@quattro/contract";
import words from "@quattro/contract/trouble.json";

import { ENGINE_NAMES } from "./members.ts";

export type Trouble =
  | "disk"
  | "folder"
  | "tooLong"
  | "refused"
  | "trust"
  | "notInstalled"
  | "pay"
  | "model"
  | "service"
  | "signIn"
  | "network"
  | "cut"
  | "unknown";

/** What happened, and what the boss has to do about it. `engine`: by its name, when the words tell which it was. */
export type TroubleText = Record<Trouble, { what: (engine: string | null) => string; todo: string }>;

// (in the contract: the core knows them for the phone by the same)
const [QUOTA, NOT_QUOTA] = [words.quota, words.notQuota].map((w) => new RegExp(w, "i"));
const KINDS = words.kinds.map(([kind, w]) => [kind as Trouble, new RegExp(w, "i")] as const);
const ENGINES = words.engines.map(([engine, w]) => [new RegExp(w, "i"), ENGINE_NAMES[engine as Engine]] as const);

/** "Not your usage limit" is a server that is busy. */
export const saysQuota = (error: string): boolean => QUOTA.test(error.replace(NOT_QUOTA, ""));

export function troubleOf(error: string): Trouble {
  return KINDS.find(([, words]) => words.test(error))?.[0] ?? "unknown";
}

/** `error` in the boss's words. */
export function plainly(error: string, text: TroubleText): { what: string; todo: string } {
  const { what, todo } = text[troubleOf(error)];
  return { what: what(ENGINES.find(([words]) => words.test(error))?.[1] ?? null), todo };
}

/** Why an engine cannot be used at all, as the settings tell apart. */
export type Unusable = "notInstalled" | "signIn" | "network" | "unknown";
export type UnusableText = Record<Unusable, { what: string; todo: string }>;

/** `missing` of an engine in the boss's words. */
export function unusableWhy(missing: string, text: UnusableText): { what: string; todo: string } {
  // (the reason Antigravity gives comes after; that a look took too long says nothing of the network)
  const why = missing.replace(/^Antigravity offers no models: /, "").replace(/^Timed out checking the engine/, "");
  const kind = troubleOf(why);
  if (kind === "notInstalled" || kind === "signIn" || kind === "network") return text[kind];
  return text[kind === "service" ? "network" : "unknown"];
}
