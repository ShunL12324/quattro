// Keyboard hints drawn as SVG keycaps.

// Keyboard hints are drawn, not typed: every glyph is a stroke path on a 12px-tall grid
// (x-height 4.6–9.6, caps 2.6–9.6), so keycaps read the same on every font and platform.
const GLYPH = {
  up: { w: 8, d: "M4 9.6V2.6M1.4 5.2 4 2.6l2.6 2.6" },
  down: { w: 8, d: "M4 2.6v7M1.4 7 4 9.6 6.6 7" },
  enter: { w: 10, d: "M8.4 2.6v3.6q0 1.6-1.6 1.6H1.6M3.8 5.6 1.6 7.8 3.8 10" },
  cmd: {
    w: 11,
    d: "M3.9 4.4h3.2v3.2H3.9zM3.9 4.4V3.2a1.2 1.2 0 1 0-1.2 1.2h1.2M7.1 4.4V3.2a1.2 1.2 0 1 1 1.2 1.2H7.1M3.9 7.6v1.2a1.2 1.2 0 1 1-1.2-1.2h1.2M7.1 7.6v1.2a1.2 1.2 0 1 0 1.2-1.2H7.1",
  },
  slash: { w: 7, d: "M1.6 2.6l3.8 7" },
  comma: { w: 4, d: "M2.2 8.4v1.2q0 1-.8 1.6" },
  C: { w: 7.6, d: "M6.4 3.6a3.5 3.5 0 1 0 0 5" },
  E: { w: 6.6, d: "M5.6 2.6H1.8v7h3.8M1.8 6.1h3.2" },
  K: { w: 7.4, d: "M1.8 2.6v7M6 2.6 1.8 7.2M3.4 5.6l2.8 4" },
  N: { w: 7.6, d: "M1.8 9.6v-7l4 7v-7" },
  c: { w: 6.6, d: "M5.4 5.4a2.5 2.5 0 1 0 0 3.2" },
  l: { w: 4, d: "M2 2.4v6.4q0 .8.8.8" },
  r: { w: 5.4, d: "M1.8 4.6v5M1.8 6.8q.5-2.2 2.9-2.1" },
  s: { w: 6.2, d: "M5 5.3q-.6-.8-1.9-.8-1.6 0-1.6 1.2 0 1 1.7 1.3 2 .4 2 1.5 0 1.2-1.8 1.2-1.5 0-2.1-1" },
  t: { w: 5.4, d: "M2.6 2.9v5.9q0 .8.9.8h.9M1.2 4.7h3.2" },
} satisfies Record<string, { w: number; d: string }>;

// a key is a named glyph or a word spelled from letter glyphs; only these keys can be drawn (a
// key missing here is a type error, not a blank app)
const KEY_GLYPHS = {
  "↑": ["up"],
  "↓": ["down"],
  "↑↓": ["up", "down"],
  "↵": ["enter"],
  "⌘": ["cmd"],
  "\\": ["slash"],
  ",": ["comma"],
  K: ["K"],
  N: ["N"],
  // written as everywhere else in the app: "Ctrl K", "Esc"
  Esc: ["E", "s", "c"],
  Ctrl: ["C", "t", "r", "l"],
} satisfies Record<string, (keyof typeof GLYPH)[]>;

export type KeyName = keyof typeof KEY_GLYPHS;

/** One keycap with a hand-drawn glyph. */
export function Key({ k }: { k: KeyName }) {
  const glyphs = KEY_GLYPHS[k].map((name) => ({ name, ...GLYPH[name] }));
  const placed = glyphs.map((g, i) => ({
    ...g,
    offset: glyphs.slice(0, i).reduce((sum, prev) => sum + prev.w, 0),
  }));
  const x = glyphs.reduce((sum, g) => sum + g.w, 0);
  const parts = placed.map((g) => (
    <path key={`${g.name}-${g.offset}`} transform={`translate(${g.offset} 0)`} d={g.d} />
  ));
  return (
    <span className="kbd" aria-label={k}>
      <svg className="kbd-glyph" viewBox={`0 0 ${x} 12`} width={x} height={12} aria-hidden>
        {parts}
      </svg>
    </span>
  );
}
