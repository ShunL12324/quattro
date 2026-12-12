// The global the design-system scripts from design/ expect: `Q` (icon motion registers
// Q.iconMotion on it). Imported first so the scripts that follow can read it.
const w = window as unknown as Record<string, unknown>;
w.Q = {};

// Springs still used by Seg, Select and the composer until their screens are ported to design/'s
// token motion (design/motion.ts). New code uses design/motion.ts.
export const SPRING = {
  snappy: { type: "spring", stiffness: 360, damping: 38 },
  follow: { type: "spring", stiffness: 900, damping: 60 },
  detent: { type: "spring", stiffness: 480, damping: 30 },
  gentle: { type: "spring", stiffness: 240, damping: 31 },
  pop: { type: "spring", visualDuration: 0.36, bounce: 0.22 },
  fill: { type: "spring", visualDuration: 0.5, bounce: 0.1 },
} as const;
