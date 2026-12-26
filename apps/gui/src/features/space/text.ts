// Words that fit their place: whole, as their first complete phrase, or as many as fit.
const SMALL = /^(a|an|the|of|in|on|to|and|for|with|its|is|at|by|from|into|as|or|around)$/i;
let pen: CanvasRenderingContext2D | null | undefined;

export function widthOf(text: string, font: string) {
  pen ??= document.createElement("canvas").getContext("2d");
  if (!pen) return text.length * 7;
  if (pen.font !== font) pen.font = font;
  return pen.measureText(text).width;
}

/** (Chinese has no spaces: there each sign may be the last one of a line) */
const partsOf = (t: string) => t.match(/[⺀-鿿＀-￯]|[^\s⺀-鿿＀-￯]+\s*|\s+/g) ?? [];

export function short(text: string, width: number, lines: number, measure: (t: string) => number): string {
  const t = text.replace(/ \(.*?\)/g, "").trim();
  const fits = (x: string) => {
    let n = 1;
    let line = "";
    for (const part of partsOf(x)) {
      if (measure(part.trimEnd()) > width) return false;
      if (measure((line + part).trimEnd()) > width) {
        n++;
        line = part;
      } else line += part;
    }
    return n <= lines;
  };
  if (!t || fits(t)) return t;
  const phrases = [...t.matchAll(/[:?;：？；]/g)].map((m) => t.slice(0, m.index + (/[?？]/.test(m[0]) ? 1 : 0)));
  const phrase = phrases.filter((x) => x.length > 11 && fits(x)).pop();
  if (phrase) return phrase;
  const parts = partsOf(t);
  const cut = () => `${parts.join("").replace(/[\s:,.;：，。；]+$/, "")}…`;
  while (parts.length > 1 && !fits(cut())) parts.pop();
  while (parts.length > 2 && SMALL.test(parts[parts.length - 1].trim())) parts.pop();
  return fits(cut()) && parts.length > 1 ? cut() : inWord(t, fits);
}

/** Cut inside a word, when whole words leave too little: a file's name, mostly. */
function inWord(t: string, fits: (x: string) => boolean) {
  let n = t.length - 1;
  while (n > 1 && !fits(`${t.slice(0, n).trimEnd()}…`)) n--;
  return `${t.slice(0, n).trimEnd()}…`;
}
