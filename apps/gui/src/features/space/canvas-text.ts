// Cached browser-font text measurement and word-wrapping for the 2D task canvas.
// Runs only during React layout memos (never in animation frames) and falls back cleanly in jsdom/SSR tests.

export type TextWeight = 400 | 500 | 600;

export interface TextMetrics {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  ctx: CanvasRenderingContext2D | null;
}

const MAX_CACHE_ENTRIES = 4000;
const widthCache = new Map<string, number>();
let cachedCtx: CanvasRenderingContext2D | null | undefined;

// Tokenize into single CJK/full-width characters, non-CJK words with trailing space, or standalone spaces.
const TOKEN_RE =
  /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|[^\s\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]+\s*|\s+/g;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (cachedCtx !== undefined) return cachedCtx;
  if (typeof document === "undefined") {
    cachedCtx = null;
    return null;
  }
  try {
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx) {
      ctx.font = "500 12px sans-serif";
      cachedCtx = ctx.measureText("M").width > 0 ? ctx : null;
    } else {
      cachedCtx = null;
    }
  } catch {
    cachedCtx = null;
  }
  return cachedCtx;
}

/** Read current UI meta font metrics once per layout pass (supports Settings -> Appearance UI size scaling). */
export function readMetaFontMetrics(explicitUiSize?: number): TextMetrics {
  let fontFamily = "system-ui, sans-serif";
  let fontSize = 12;
  if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
    const bodyFamily = document.body ? getComputedStyle(document.body).fontFamily.trim() : "";
    if (bodyFamily) fontFamily = bodyFamily;
  }
  if (typeof explicitUiSize === "number" && Number.isFinite(explicitUiSize) && explicitUiSize > 0) {
    fontSize = Math.max(12, explicitUiSize - 1);
  } else if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
    const rawUi = getComputedStyle(document.documentElement).getPropertyValue("--ui-size").trim();
    const uiSize = Number.parseFloat(rawUi);
    if (Number.isFinite(uiSize) && uiSize > 0) fontSize = Math.max(12, uiSize - 1);
  }
  return {
    fontFamily,
    fontSize,
    lineHeight: Math.ceil(fontSize) + 4,
    ctx: getMeasureContext(),
  };
}

function fallbackWidth(text: string, fontSize: number, weight: number): number {
  const boldBoost = weight >= 500 ? 1.03 : 1;
  let total = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code > 0xff) {
      total += fontSize;
    } else if (ch === " " || ch === "\t") {
      total += fontSize * 0.28;
    } else if ("ilI1.,;:'|!()[]tfjr".includes(ch)) {
      total += fontSize * 0.3;
    } else if ("MW@#%&QGO".includes(ch)) {
      total += fontSize * 0.74;
    } else if (code >= 65 && code <= 90) {
      total += fontSize * 0.62;
    } else {
      total += fontSize * 0.5;
    }
  }
  return total * boldBoost;
}

/** Measure single-line rendered width in CSS pixels for a text run in the UI meta font. */
function measureMetaWidth(
  text: string,
  weight: TextWeight = 500,
  metrics: TextMetrics = readMetaFontMetrics(),
): number {
  if (!text) return 0;
  const font = `${weight} ${metrics.fontSize}px ${metrics.fontFamily}`;
  const key = `${font}\0${text}`;
  const cached = widthCache.get(key);
  if (cached !== undefined) return cached;

  let width: number;
  if (metrics.ctx) {
    if (metrics.ctx.font !== font) metrics.ctx.font = font;
    width = metrics.ctx.measureText(text).width;
  } else {
    width = fallbackWidth(text, metrics.fontSize, weight);
  }

  if (widthCache.size >= MAX_CACHE_ENTRIES) widthCache.clear();
  widthCache.set(key, width);
  return width;
}

function advanceLongWord(
  word: string,
  usableWidth: number,
  maxLines: number,
  weight: TextWeight,
  metrics: TextMetrics,
  state: { lines: number; lineWidth: number },
) {
  for (const ch of word) {
    const cw = measureMetaWidth(ch, weight, metrics);
    if (state.lineWidth > 0 && state.lineWidth + cw > usableWidth) {
      state.lines += 1;
      if (state.lines >= maxLines) return;
      state.lineWidth = cw;
    } else {
      state.lineWidth += cw;
    }
  }
}

/** Count wrapped lines (capped to `maxLines`) matching CSS word-wrap + `overflow-wrap: anywhere`. */
export function measureMetaLines(
  text: string,
  maxWidth: number,
  maxLines: number,
  weight: TextWeight,
  metrics: TextMetrics = readMetaFontMetrics(),
): number {
  const trimmed = text.trim();
  if (!trimmed || maxLines <= 0) return 0;
  const usable = Math.max(24, maxWidth);
  const paragraphs = trimmed.split(/\r?\n/);
  const state = { lines: 0, lineWidth: 0 };

  for (const raw of paragraphs) {
    const paragraph = raw.trim();
    if (!paragraph) continue;
    state.lines += 1;
    state.lineWidth = 0;
    if (state.lines >= maxLines) return maxLines;

    const tokens = paragraph.match(TOKEN_RE);
    if (!tokens) continue;
    for (const token of tokens) {
      const word = token.trimEnd();
      if (!word) {
        if (state.lineWidth > 0) state.lineWidth += measureMetaWidth(token, weight, metrics);
        continue;
      }
      const wordWidth = measureMetaWidth(word, weight, metrics);
      if (state.lineWidth > 0 && state.lineWidth + wordWidth > usable) {
        state.lines += 1;
        state.lineWidth = 0;
        if (state.lines >= maxLines) return maxLines;
      }
      if (wordWidth > usable) {
        advanceLongWord(word, usable, maxLines, weight, metrics, state);
        if (state.lines >= maxLines) return maxLines;
        const trailing = token.slice(word.length);
        if (trailing) state.lineWidth += measureMetaWidth(trailing, weight, metrics);
      } else {
        state.lineWidth += measureMetaWidth(token, weight, metrics);
      }
    }
  }
  return Math.min(maxLines, Math.max(1, state.lines));
}
