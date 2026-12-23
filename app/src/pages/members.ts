// What the members page works out: names, the engine and model a member runs on, and what can be chosen.
import type { Engine, EngineInfo, Member } from "@quattro/contract";

export const ENGINES: readonly Engine[] = ["claude", "codex", "agy"];
export const ENGINE_NAMES: Readonly<Record<Engine, string>> = {
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
};

/** The core's rule (`is_name` in `core/src/model.rs`): one lowercase word, as `@name` finds it. */
export const isName = (name: string): boolean =>
  /^[a-z][a-z0-9-]{0,23}$/.test(name) && !name.endsWith("-") && name !== "boss";

/** Standing members that are still there, in the order they came. */
export const standing = (members: readonly Member[]): Member[] =>
  members.filter((m) => m.post === null && !m.left).sort((a, b) => a.id - b.id);

/** `Claude · opus`; without a model of its own, the engine's name alone. */
export const runsOn = (member: Pick<Member, "engine" | "model">): string =>
  member.model ? `${ENGINE_NAMES[member.engine]} · ${member.model}` : ENGINE_NAMES[member.engine];

export const engineInfo = (engines: readonly EngineInfo[] | null, engine: Engine): EngineInfo | undefined =>
  engines?.find((e) => e.engine === engine);

/**
 * The models to choose from: first `""`, the engine's own default, named if it is known. `kept`: the one the member
 * has, which stays on the list even when the engine does not name it.
 */
export function modelOptions(
  info: EngineInfo | undefined,
  kept: string | null,
  defaultLabel: (model?: string) => string,
): { value: string; label: string }[] {
  const [first, ...others] = info?.models ?? [];
  if (kept && !others.includes(kept)) others.unshift(kept);
  return [{ value: "", label: defaultLabel(first) }, ...others.map((m) => ({ value: m, label: m }))];
}
