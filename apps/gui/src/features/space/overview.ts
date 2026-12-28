// Pure data shaping for the flat 2D project overview and deduplicated Members panel.
import type { Link, Model, One, Zone } from "./model";

export interface ActiveHead {
  one: One;
  mark: "ask" | "bad" | "run";
}

export interface OverviewLinkPair {
  /** Prerequisite thread id (or first thread id for shared files). */
  from: number;
  /** Dependent thread id (or second thread id for shared files). */
  to: number;
  kind: "waits" | "shares";
}

const HEAD_RANK: Record<ActiveHead["mark"], number> = { ask: 0, bad: 1, run: 2 };
const MAX_HEADS = 3;

/** Whether a thread belongs in the quiet Resting section at the bottom of the overview. */
export function isRestingZone(z: Zone): boolean {
  if (z.goal === null) return false;
  if (z.held !== null) return false;
  if (z.standing !== "idle" && z.standing !== "done") return false;
  return !z.people.some((p) => p.one.does !== "free");
}

/** Splits overview zones into active/urgent/waiting first and quiet resting threads below. */
export function splitOverviewZones(zones: Zone[]): { active: Zone[]; resting: Zone[] } {
  const active: Zone[] = [];
  const resting: Zone[] = [];
  for (const z of zones) {
    if (isRestingZone(z)) resting.push(z);
    else active.push(z);
  }
  return { active, resting };
}

/** Whether every step of a thread is complete (and it has at least one step). */
export const isZoneAllDone = (z: Zone) => (z.total > 0 && z.done === z.total) || z.standing === "done";

/** Active people who get a 3D head in the overview row (asking, blocked/failed, or working). */
export function activeHeadsOf(z: Zone): { heads: ActiveHead[]; more: number } {
  const seen = new Set<string>();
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

/** Flat quiet glyph when a thread has no active 3D heads. */
export function zoneGlyph(z: Zone): "done" | "wait" | "rest" {
  if (isZoneAllDone(z)) return "done";
  if (z.held?.is === "waits" || z.held?.is === "handed" || z.standing === "waits") return "wait";
  return "rest";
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

/** Directed pairs for the left-gutter SVG connectors (prerequisite -> dependent for waits). */
export function overviewLinkPairs(links: Link[]): OverviewLinkPair[] {
  const out: OverviewLinkPair[] = [];
  for (const l of links) {
    if (l.waits !== undefined) {
      const prereq = l.waits === l.a ? l.b : l.a;
      out.push({ from: prereq, to: l.waits, kind: "waits" });
    } else if (l.files > 0) {
      out.push({ from: l.a, to: l.b, kind: "shares" });
    }
  }
  return out;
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
    zone.steps.filter((s) => s.state === "ask" || s.state === "bad" || s.state === "run").map((s) => s.id),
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
