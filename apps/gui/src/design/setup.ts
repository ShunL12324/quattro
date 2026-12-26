// The global the design-system scripts from design/ expect: `Q` (icon motion registers
// Q.iconMotion on it). Imported first so the scripts that follow can read it.
const w = window as unknown as Record<string, unknown>;
w.Q = {};
