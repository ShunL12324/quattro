// Globals the design-system scripts (copied from design/) expect: Motion and Q.SPRING.
// Imported first so the side-effect scripts that follow can read them.
import * as Motion from "motion";

export const SPRING = {
  snappy: { type: "spring", stiffness: 360, damping: 38 },
  follow: { type: "spring", stiffness: 900, damping: 60 },
  detent: { type: "spring", stiffness: 480, damping: 30 },
  gentle: { type: "spring", stiffness: 240, damping: 31 },
  pop: { type: "spring", visualDuration: 0.36, bounce: 0.22 },
  fill: { type: "spring", visualDuration: 0.5, bounce: 0.1 },
} as const;

const w = window as unknown as Record<string, unknown>;
w.Motion = Motion;
w.Q = { SPRING };
