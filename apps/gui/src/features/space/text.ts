// Words that fit their place: whole, as their first complete phrase, or as many as fit.
const SMALL = /^(a|an|the|of|in|on|to|and|for|with|its|is|at|by|from|into|as|or|around)$/i;
let pen: CanvasRenderingContext2D | null | undefined;
/** What was measured, by font: the same words are asked for again in every picture. */
const widths = new Map<string, Map<string, number>>();
const MOST = 5000;

export function widthOf(text: string, font: string) {
  if (pen === undefined) {
    pen = document.createElement("canvas").getContext("2d");
    // (letters that arrive later have other widths)
    document.fonts?.addEventListener("loadingdone", () => widths.clear());
  }
  if (!pen) return text.length * 7;
  let known = widths.get(font);
  if (!known) widths.set(font, (known = new Map<string, number>()));
  let w = known.get(text);
  if (w === undefined) {
    // (set each time: the pen gives its font back in other words, so the two cannot be compared)
    pen.font = font;
    w = pen.measureText(text).width;
    if (known.size >= MOST) known.clear();
    known.set(text, w);
  }
  return w;
}

/** (Chinese has no spaces: there each sign may be the last one of a line) */
const partsOf = (t: string) => t.match(/[⺀-鿿＀-￯]|[^\s⺀-鿿＀-￯]+\s*|\s+/g) ?? [];

/** How many lines a text takes in this width, and how wide the widest of them is. */
export function rowsOf(text: string, width: number, measure: (t: string) => number) {
  let [n, line, wide] = [1, "", 0];
  for (const part of partsOf(text.trim())) {
    if (line && measure((line + part).trimEnd()) > width) {
      wide = Math.max(wide, measure(line.trimEnd()));
      [n, line] = [n + 1, part];
    } else line += part;
  }
  return { n, w: Math.min(width, Math.max(wide, measure(line.trimEnd()))) };
}

/** `least`: a phrase that ends before it is not enough, more of the text is wanted. */
export function short(text: string, width: number, lines: number, measure: (t: string) => number, least = 11): string {
  const t = text.replace(/ \(.*?\)/g, "").trim();
  /** How many of the parts have room. It looks no further than that: a text can be a whole message. */
  const room = (parts: string[]) => {
    let n = 1;
    let line = "";
    for (const [i, part] of parts.entries()) {
      if (measure(part.trimEnd()) > width) return i;
      if (measure((line + part).trimEnd()) > width) {
        if (++n > lines) return i;
        line = part;
      } else line += part;
    }
    return parts.length;
  };
  const fits = (x: string) => {
    const parts = partsOf(x);
    return room(parts) === parts.length;
  };
  const all = partsOf(t);
  const most = room(all);
  if (most === all.length) return t;
  // (one part more than has room: without its comma it may still fit)
  const parts = all.slice(0, most + 1);
  const near = parts.join("").length;
  const phrases = [...t.slice(0, near + 1).matchAll(/[:?;：？；]/g)].map((m) =>
    t.slice(0, m.index + (/[?？]/.test(m[0]) ? 1 : 0)),
  );
  const phrase = phrases.filter((x) => x.length > least && fits(x)).pop();
  if (phrase) return phrase;
  const cut = () => `${parts.join("").replace(/[\s:,.;：，。；]+$/, "")}…`;
  while (parts.length > 1 && !fits(cut())) parts.pop();
  const whole = cut();
  while (parts.length > 2 && SMALL.test(parts[parts.length - 1].trim())) parts.pop();
  // (a line that would end in its middle rather ends with a small word, or in a word)
  const full = (x: string) => fits(x) && (lines > 1 || measure(x) > 0.85 * width);
  return (parts.length > 1 && [cut(), whole].find(full)) || inWord(t, fits);
}

/** Cut inside a word, when whole words leave too little: a file's name, mostly. */
function inWord(t: string, fits: (x: string) => boolean) {
  const cut = (n: number) => `${t.slice(0, n).trimEnd()}…`;
  let [n, over] = [1, t.length];
  while (over - n > 1) {
    const half = (n + over) >> 1;
    if (fits(cut(half))) n = half;
    else over = half;
  }
  return cut(n);
}
