// Pure data shaping for the flat 2D project overview and deduplicated Members panel.
import type { Link, Model, One, Zone } from "./model";

export interface ActiveHead {
  one: One;
  mark: "ask" | "bad" | "run";
}

const HEAD_RANK: Record<ActiveHead["mark"], number> = { ask: 0, bad: 1, run: 2 };
const MAX_HEADS = 3;

/** Whether a thread belongs in the quiet Resting section at the bottom of the overview. */
export function isRestingZone(z: Zone): boolean {
  if (z.goal === null) return false;
  // (a turn that broke off after everything was finished holds nothing up)
  if (z.held?.over) return !z.people.some((p) => p.one.does === "work" || p.one.does === "ask");
  if (z.held !== null) return false;
  const still = z.standing === "quiet" && isZoneAllDone(z);
  if (z.standing !== "idle" && z.standing !== "done" && !still) return false;
  return !z.people.some((p) => p.one.does !== "free");
}

/** Splits overview zones into active/urgent/waiting first and resting threads below, those with work left before those
 *  all done. */
export function splitOverviewZones(zones: Zone[]): { active: Zone[]; resting: Zone[] } {
  const active: Zone[] = [];
  const resting: Zone[] = [];
  for (const z of zones) {
    if (isRestingZone(z)) resting.push(z);
    else active.push(z);
  }
  resting.sort((a, b) => Number(isZoneAllDone(a)) - Number(isZoneAllDone(b)));
  return { active, resting };
}

/** Whether every step of a thread is complete (and it has at least one step). */
export const isZoneAllDone = (z: Zone) => (z.total > 0 && z.done === z.total) || z.standing === "done";

/** Active people (asking, blocked/failed, or working) who are not `seated` on the thread's small map already. */
export function activeHeadsOf(z: Zone, seated: Iterable<string> = []): { heads: ActiveHead[]; more: number } {
  const seen = new Set(seated);
  const all: ActiveHead[] = [];
  for (const { one } of z.people) {
    if (one.does !== "ask" && one.does !== "stuck" && one.does !== "work") continue;
    if (seen.has(one.name)) continue;
    seen.add(one.name);
    const mark: ActiveHead["mark"] = one.does === "ask" ? "ask" : one.does === "stuck" ? "bad" : "run";
    all.push({ one, mark });
  }
  all.sort((a, b) => HEAD_RANK[a.mark] - HEAD_RANK[b.mark]);
  return { heads: all.slice(0, MAX_HEADS), more: Math.max(0, all.length - MAX_HEADS) };
}

export type ZoneState = "ask" | "bad" | "failed" | "handed" | "stopped" | "run";

/** The one word for how a thread stands; null where a line below says it (it waits for another), or nothing moves. */
export function zoneStateOf(z: Zone): ZoneState | null {
  const held = z.held && !z.held.over ? z.held.is : null;
  if (held === "waits") return null;
  return held ?? (z.people.some((p) => p.one.does === "work") ? "run" : null);
}

/** Owner or resting member name to show on a quiet thread row, if any. */
export function restingNameOf(z: Zone): string {
  return z.front[0]?.one.name ?? z.people[0]?.one.name ?? "";
}

/** Inter-thread links touching one zone, resolved to thread names. */
export function zoneRelations(zone: Zone, links: Link[], zones: Zone[]) {
  const byId = new Map(zones.map((z) => [z.id, z.name]));
  const shares: { thread: string; count: number }[] = [];
  const waitsOn: string[] = [];
  for (const l of links) {
    if (l.a !== zone.id && l.b !== zone.id) continue;
    const otherId = l.a === zone.id ? l.b : l.a;
    const otherName = byId.get(otherId);
    if (!otherName) continue;
    if (l.waits === zone.id) waitsOn.push(otherName);
    if (l.files > 0) shares.push({ thread: otherName, count: l.files });
  }
  return { waitsOn, shares };
}

/** Primary target card when clicking Main thread in overview (most urgent open task, if any). */
export function mainTargetCard(z: Zone): number | null {
  const urgent = z.steps.find((s) => s.id > 0 && (s.state === "ask" || s.state === "bad"));
  const first = urgent ?? z.steps.find((s) => s.id > 0);
  return first ? first.id : null;
}

/** Names already represented on the current map/plan (excluding unlinked active people, which MemberList owns). */
export function shownInMapNames(model: Model, active: number, project: number): Set<string> {
  const shown = new Set<string>();
  if (active === project) {
    for (const z of model.zones) {
      for (const { one } of z.people) {
        if (one.does === "ask" || one.does === "stuck" || one.does === "work") shown.add(one.name);
      }
    }
    return shown;
  }
  const zone = model.zones.find((z) => z.id === active);
  if (!zone) return shown;
  const stepIds = new Set(zone.steps.map((s) => s.id));
  const activeStepIds = new Set(
    zone.steps.filter((s) => ["ask", "bad", "question", "run"].includes(s.state)).map((s) => s.id),
  );
  const restingThread = zone.steps.length === 0 || (zone.total > 0 && zone.done === zone.total);
  for (const p of zone.people) {
    const linked = p.at !== null && stepIds.has(p.at);
    if (linked) {
      if (activeStepIds.has(p.at!) && (p.one.does === "ask" || p.one.does === "stuck" || p.one.does === "work")) {
        shown.add(p.one.name);
      }
    } else if (restingThread && p.one.does === "free") {
      shown.add(p.one.name);
    }
  }
  return shown;
}

/** A map is shown while there is work left. */
export const hasMap = (zone: Zone) => zone.steps.some((step) => step.state !== "done");

/** Side by side: each goes, in order, where the most room is left. */
export function inColumns<T>(items: readonly T[], count: number, height: (item: T) => number): T[][] {
  const columns = Array.from({ length: count }, () => ({ items: [] as T[], height: 0 }));
  for (const item of items) {
    const least = columns.reduce((a, b) => (b.height < a.height ? b : a));
    least.items.push(item);
    least.height += height(item);
  }
  return columns.map((column) => column.items);
}
