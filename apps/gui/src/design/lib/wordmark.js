// QUATTRO wordmark, drawn as strokes on a 20-unit cap height (no font).
// Q = the mark (three arcs + baton), TT share one beam, O closes the word.
// `cap`: "butt" (machined) or "round" (soft). Stroke scales with the mark.
(() => {
  const CAP = 20, SW = 2.5, GAP = 6.5;
  const r = CAP / 2;

  // The mark's arcs (82° each, two 24° gaps, 66° opening at 45°), on a radius-r circle.
  function arcPath(cx, cy, rad, a0, a1) {
    const p = (a) => [cx + rad * Math.cos((a * Math.PI) / 180), cy + rad * Math.sin((a * Math.PI) / 180)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${rad} ${rad} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }
  const glyphs = {
    // advance width, path builder (x offset → d)
    Q: [CAP, (x) => {
      const cx = x + r, cy = r, rr = r - SW / 2;
      const d = [[-70, 12], [78, 160], [184, 266]].map(([a, b]) => arcPath(cx, cy, rr, a, b)).join("");
      const k = Math.SQRT1_2;
      return { d, accent: `M${(cx + 4.2 * k).toFixed(2)} ${(cy + 4.2 * k).toFixed(2)}L${(cx + 13.6 * k).toFixed(2)} ${(cy + 13.6 * k).toFixed(2)}` };
    }],
    U: [15, (x) => ({ d: `M${x + SW / 2} 0V12.5a6.25 6.25 0 0 0 ${15 - SW} 0V0` })],
    A: [17, (x) => ({ d: `M${x} ${CAP}L${x + 8.5} 0L${x + 17} ${CAP}M${x + 4.2} 14h8.6` })],
    TT: [27, (x) => ({ d: `M${x} ${SW / 2}H${x + 27}M${x + 6.75} ${SW / 2}V${CAP}M${x + 20.25} ${SW / 2}V${CAP}` })],
    R: [14, (x) => ({ d: `M${x + SW / 2} ${CAP}V${SW / 2}H${x + 7.5}a5.5 5.5 0 0 1 0 11H${x + SW / 2}M${x + 7.5} 12.5L${x + 14} ${CAP}` })],
    O: [CAP, (x) => ({ d: `M${x + r} ${SW / 2}a${r - SW / 2} ${r - SW / 2} 0 1 1 0 ${CAP - SW}a${r - SW / 2} ${r - SW / 2} 0 1 1 0 ${-(CAP - SW)}` })],
  };
  const ORDER = ["Q", "U", "A", "TT", "R", "O"];

  function wordmark({ height = 20, cap = "butt", accent = "var(--signal)", gap = GAP } = {}) {
    let x = 0, d = "", acc = "";
    ORDER.forEach((g, i) => {
      const [w, build] = glyphs[g];
      const out = build(x);
      d += out.d;
      if (out.accent) acc = out.accent;
      x += w + (i < ORDER.length - 1 ? gap : 0);
    });
    const pad = SW;
    const vb = `${-pad} ${-pad} ${x + pad * 2} ${CAP + pad * 2}`;
    const w = ((x + pad * 2) / (CAP + pad * 2)) * height;
    const join = cap === "butt" ? "miter" : "round";
    return `<svg class="q-wordmark-svg" width="${w.toFixed(1)}" height="${height}" viewBox="${vb}" fill="none" stroke-width="${SW}" stroke-linecap="${cap}" stroke-linejoin="${join}" aria-label="QUATTRO" role="img"><path d="${d}" stroke="currentColor"/><path class="wm-baton" d="${acc}" stroke="${accent}"/></svg>`;
  }

  window.QWordmark = { wordmark };
})();
