(() => {
// Quattro logo system. Geometry is defined once here and reused by the spec,
// the exported SVG files and (later) the app.
//
// Construction (64-unit grid, center 32,32, radius 20):
//   three arcs of 82°, separated by two 24° gaps, leaving a 66° opening at
//   the lower right; the tail runs through that opening along 45°, from r=9
//   to r=28. The mark is mirror-symmetric about the baton axis.
//   Three voices + the baton = four strokes, ordered clockwise from the opening.

const MARK = {
  viewBox: "0 0 64 64",
  stroke: 5.5,
  arcs: [
    // Ordered clockwise starting after the 66° opening (78° → 12°),
    // so assemble & working sweep continuously around the ring before the baton lands.
    ["M36.16 51.56 A20 20 0 0 1 13.21 38.84", "agy"],     // 78° → 160° (lower-left)
    ["M12.05 30.6 A20 20 0 0 1 30.6 12.05", "claude"],    // 184° → 266° (upper-left)
    ["M38.84 13.21 A20 20 0 0 1 51.56 36.16", "codex"],   // 290° (-70°) → 12° (upper-right)
  ],
  tail: "M38.36 38.36 L51.8 51.8",
};

const ARC_LEN = 28.7; // 82° of r=20 ≈ 28.62
const TAIL_LEN = 19;

/** Optical stroke weight when stroke is not explicitly overridden. */
function opticalStroke(size) {
  if (size <= 18) return 7.2;
  if (size <= 28) return 6.4;
  return MARK.stroke;
}

/**
 * The mark as an SVG string.
 * variant: "mono" (currentColor), "signal" (mono arcs, signal tail), "voices" (engine-colored arcs).
 * anim: "" | "assemble" | "working" | "beacon".
 */
function mark({ size = 64, variant = "signal", anim = "", stroke, title = "Quattro" } = {}) {
  const sw = stroke ?? opticalStroke(size);
  const arcColor = (role) => (variant === "voices" ? `var(--voice-${role})` : "currentColor");
  const tailColor = variant === "mono" ? "currentColor" : "var(--signal-fill, var(--signal))";
  const arcs = MARK.arcs
    .map(
      ([d, role], i) =>
        `<path class="q-arc q-arc-${i}" d="${d}" stroke="${arcColor(role)}" style="--len:${ARC_LEN};--i:${i}"/>`,
    )
    .join("");
  return `<svg class="q-mark ${anim ? `q-mark--${anim}` : ""}" width="${size}" height="${size}" viewBox="${MARK.viewBox}" fill="none" stroke-width="${sw}" stroke-linecap="round" role="img" aria-label="${title}">${arcs}<path class="q-tail" d="${MARK.tail}" stroke="${tailColor}" style="--len:${TAIL_LEN}"/></svg>`;
}

/** Construction drawing: guide circles, symmetry & gap rays, non-overlapping callouts. */
function construction(size = 300) {
  // Padded viewBox (-10 -6 84 76) prevents edge clipping and keeps callouts clear of the 5.5u strokes.
  const guide = `
    <rect x="0" y="0" width="64" height="64" rx="1.5" stroke="var(--line-faint)" stroke-width=".25"/>
    <circle cx="32" cy="32" r="20" stroke="var(--line-strong)" stroke-width=".25" stroke-dasharray="1 1"/>
    <circle cx="32" cy="32" r="9" stroke="var(--line-strong)" stroke-width=".25" stroke-dasharray="1 1"/>
    <circle cx="32" cy="32" r="28" stroke="var(--line)" stroke-width=".25" stroke-dasharray="1 1"/>
    <path d="M32 2V62M2 32H62" stroke="var(--line-faint)" stroke-width=".25"/>
    <path d="M9 9L57 57" stroke="var(--signal-line)" stroke-width=".3" stroke-dasharray="1.2 .8"/>
    <path d="M32 32L39.88 4.10M32 32L30.05 3.07M32 32L4.75 41.92M32 32L3.07 30.05M32 32L59.37 37.82M32 32L37.82 59.37" stroke="var(--line)" stroke-width=".22" stroke-dasharray=".7 .9"/>
    <circle cx="32" cy="32" r=".75" fill="var(--text-3)"/>`;
  const labels = `<g font-family="var(--font-mono)" font-size="2.15" fill="var(--text-3)">
    <text x="35" y="2.2" text-anchor="middle">24° gap</text>
    <text x="-1.2" y="36.8" text-anchor="end">24°</text>
    <text x="56.5" y="47.2">66°</text>
    <text x="56.5" y="50.2" fill="var(--text-4)">opening</text>
    <text x="48" y="63.2" fill="var(--signal)">45° baton</text>
    <text x="25.5" y="29.8">r9</text>
    <text x="15.2" y="9.5">r20</text>
    <path d="M18.8 10.6L21.6 14.2" stroke="var(--text-4)" stroke-width=".22"/>
  </g>`;
  const strokes = MARK.arcs
    .map(([d]) => `<path d="${d}" stroke="var(--text-1)" stroke-width="5.5" stroke-linecap="round" opacity=".92"/>`)
    .join("");
  return `<svg width="${size}" height="${size}" viewBox="-10 -6 84 76" fill="none">${guide}${strokes}<path d="${MARK.tail}" stroke="var(--signal-fill, var(--signal))" stroke-width="5.5" stroke-linecap="round"/>${labels}</svg>`;
}

/** App icon: a warm graphite tile with the mark; `platform` picks the safe area. */
function appIcon({ size = 160, platform = "mac" } = {}) {
  // macOS: 824/1024 rounded-rect body with shadow; Windows: full-bleed squircle tile.
  const uid = `${platform}-${size}`;
  const inset = platform === "mac" ? 100 : 0;
  const body = 1024 - inset * 2;
  const rx = platform === "mac" ? 185 : 196;
  // optical sizes: at 16–48 px the mark grows and its strokes get heavier, so it still reads
  const grow = size <= 20 ? 1.24 : size <= 32 ? 1.16 : size <= 48 ? 1.06 : 1;
  const m = (platform === "mac" ? 0.62 : 0.6) * grow;
  const markSize = body * m;
  const off = inset + (body - markSize) / 2;
  const s = markSize / 64;
  const sw = size <= 20 ? 8.4 : size <= 24 ? 7.2 : size <= 40 ? 6.2 : 5.5;
  const arcs = MARK.arcs.map(([d]) => `<path d="${d}" stroke="#f2f0e9"/>`).join("");
  return `<svg width="${size}" height="${size}" viewBox="0 0 1024 1024" fill="none">
    <defs>
      <linearGradient id="ai-bg-${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#252420"/><stop offset="1" stop-color="#0d0d0b"/>
      </linearGradient>
      <radialGradient id="ai-glow-${uid}" cx=".72" cy=".74" r=".44">
        <stop offset="0" stop-color="#f4b740" stop-opacity=".26"/><stop offset="1" stop-color="#f4b740" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="ai-edge-${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".35" stop-color="#fff" stop-opacity=".03"/><stop offset="1" stop-color="#000" stop-opacity=".25"/>
      </linearGradient>
    </defs>
    ${platform === "mac" ? `<rect x="${inset}" y="${inset + 16}" width="${body}" height="${body}" rx="${rx}" fill="#000" opacity=".36" filter="blur(20px)"/>` : ""}
    <rect x="${inset}" y="${inset}" width="${body}" height="${body}" rx="${rx}" fill="url(#ai-bg-${uid})"/>
    <rect x="${inset}" y="${inset}" width="${body}" height="${body}" rx="${rx}" fill="url(#ai-glow-${uid})"/>
    <rect x="${inset + 3}" y="${inset + 3}" width="${body - 6}" height="${body - 6}" rx="${rx - 3}" stroke="url(#ai-edge-${uid})" stroke-width="6"/>
    <g transform="translate(${off} ${off}) scale(${s})" stroke-width="${sw}" stroke-linecap="round">${arcs}<path d="${MARK.tail}" stroke="#f4b740"/></g>
  </svg>`;
}

/** Horizontal lockup: mark + wordmark. Optical gap compensates for the mark's internal viewBox inset. */
function lockup({ height = 40, variant = "signal" } = {}) {
  return `<span class="q-lockup" style="--h:${height}px">${mark({ size: height, variant })}<span class="q-wordmark">quattro</span></span>`;
}

window.QLogo = { MARK, mark, construction, appIcon, lockup };
})();
