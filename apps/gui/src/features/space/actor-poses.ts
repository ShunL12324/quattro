// Pose derivation and camera framing for live 3D TaskActors: maps real Job/One/Now states to
// Quattro's existing figure poses and keeps upper-body, hands, and props legible at card sizes.
import { figureFor } from "../../design/figures";
import type { Act } from "./figures";
import { KNOWN } from "./figures-made";
import { DOING } from "./figures-poses";
import type { Job, Now, One } from "../work/model";

export interface ActorFraming {
  /** Horizontal camera target offset in figure units (+x is viewer right). */
  cx: number;
  /** Vertical camera target offset in figure units. */
  cy: number;
  /** Visible vertical span at z = 0 (smaller zooms in tighter). */
  span: number;
}

const VALID_FIGURES = new Set<string>(KNOWN);
const VALID_ACTS = new Set<string>(Object.keys(DOING));
const ACTIVE_ACTS = new Set<Act>(["ask", "stuck", "write", "read", "run", "cheer", "walk"]);

const FRAMING: Partial<Record<Act, ActorFraming>> = {
  // Generous framing for waving hand (+x) and yellow ? sign (-x) without clipping.
  ask: { cx: -0.12, cy: 0.51, span: 1.32 },
  // Tighter framing on head, laptop screen, and rapidly typing hands.
  write: { cx: 0.04, cy: 0.5, span: 1.08 },
  // Framing for worried face, raised hands, and bobbing red ! mark (+x, high).
  stuck: { cx: 0.06, cy: 0.59, span: 1.24 },
  sleep: { cx: -0.14, cy: 0.58, span: 1.28 },
  wait: { cx: 0.1, cy: 0.52, span: 1.22 },
  read: { cx: 0, cy: 0.53, span: 1.14 },
  run: { cx: 0.02, cy: 0.53, span: 1.14 },
  hand: { cx: 0, cy: 0.53, span: 1.16 },
  cheer: { cx: 0, cy: 0.56, span: 1.32 },
};

const DEFAULT_FRAMING: ActorFraming = { cx: 0, cy: 0.54, span: 1.14 };
/** One frame for everybody who sits: the ground is always at the same height of the picture. */
const SITTING: ActorFraming = { cx: 0, cy: 0.68, span: 1.56 };

function workAct(kind: Now["kind"] | undefined): Act {
  if (kind === "read" || kind === "search" || kind === "web") return "read";
  if (kind === "run" || kind === "tool") return "run";
  return "write";
}

/** Valid figure id in KNOWN; unknown or empty values fall back via seed or KNOWN[0]. */
export function resolveActorFigure(figure: string, seed?: string): string {
  const clean = figure.trim().toLowerCase();
  if (VALID_FIGURES.has(clean)) return clean;
  if (seed) {
    const derived = figureFor(seed);
    if (VALID_FIGURES.has(derived)) return derived;
  }
  return KNOWN[0];
}

/** Valid Act from DOING; falls back to "stand". */
export function resolveActorAct(act: string): Act {
  return (VALID_ACTS.has(act) ? act : "stand") as Act;
}

/** Camera framing for an Act so faces, hands, and props stay legible from 46px cards to zoomed views. */
export function framingForAct(act: Act, sits = false): ActorFraming {
  if (sits) return SITTING;
  return FRAMING[act] ?? DEFAULT_FRAMING;
}

/** Derive the 3D rig Act for a task card from its actual Job state and live activity. */
export function actorActForJob(job: Pick<Job, "state" | "idle" | "member">, now?: Now): Act {
  if (job.member === "broke") return "stuck";
  if (job.member === "works") return workAct(now?.kind);
  if (job.state === "ask") return "ask";
  if (job.state === "bad") return "stuck";
  if (job.state === "run") return job.idle ? "wait" : workAct(now?.kind);
  if (job.state === "handed") return "hand";
  if (job.state === "done") return "stand";
  return "wait";
}

/** Whether a task card's 3D actor should continuously animate while visible (false for idle/quiet cards). */
export function isJobActorAnimated(job: Pick<Job, "state" | "idle" | "member">): boolean {
  if (job.member || job.state === "ask" || job.state === "bad") return true;
  return job.state === "run" && !job.idle;
}

/** Derive the 3D rig Act for a person without a task card (e.g. active unlinked member or portrait). */
export function actorActForPerson(one: Pick<One, "does">, now?: Now): Act {
  if (one.does === "ask") return "ask";
  if (one.does === "stuck") return "stuck";
  if (one.does === "work") return workAct(now?.kind);
  if (one.does === "wait") return "wait";
  return "sleep";
}

/** Whether an unlinked person's 3D actor should continuously animate while visible. */
export function isPersonActorAnimated(one: Pick<One, "does">): boolean {
  return one.does === "ask" || one.does === "stuck" || one.does === "work";
}

/** Default animation flag when callers specify only an Act. */
export function isActAnimatedByDefault(act: Act): boolean {
  return ACTIVE_ACTS.has(act);
}
