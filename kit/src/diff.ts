// Pure unified-diff parser and side-by-side pairing for DiffView.
// Accepts hunks-only patches (`@@ -a,b +c,d @@`) as well as full git unified diffs.

export interface DiffLine {
  kind: "ctx" | "del" | "add";
  oldNum: number | null;
  newNum: number | null;
  text: string;
  /** Reads the same as the line it takes the place of: only how it ends is different. */
  ending?: true;
}

export type DiffItem = { type: "hunk"; header: string } | { type: "line"; line: DiffLine };

export type SplitItem =
  { type: "hunk"; header: string } | { type: "pair"; left: DiffLine | null; right: DiffLine | null };

export interface ParsedPatch {
  items: DiffItem[];
  added: number;
  removed: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const HEADER_RE = /^(?:diff |index |--- |\+\+\+ |new file|deleted file|old mode|new mode|similarity|rename |Binary )/;
/** Caps individual rendered lines so minified single-line files cannot freeze layout. */
const MAX_LINE_CHARS = 4000;

function clipLine(text: string): string {
  return text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}…` : text;
}

/** Parses a unified diff patch into hunk headers and numbered lines. */
export function parsePatch(patch: string): ParsedPatch {
  if (!patch) return { items: [], added: 0, removed: 0 };
  const body = patch.replace(/\r?\n$/, "");
  if (!body) return { items: [], added: 0, removed: 0 };

  const items: DiffItem[] = [];
  let added = 0;
  let removed = 0;
  let oldNum = 1;
  let newNum = 1;
  let inHunk = false;

  // Deletions that no addition stands against yet.
  let gone: string[] = [];

  for (const full of body.split("\n")) {
    const raw = full.endsWith("\r") ? full.slice(0, -1) : full;
    if (!raw.startsWith("+") && !raw.startsWith("-") && !raw.startsWith("\\")) gone = [];
    if (raw.startsWith("@@")) {
      const m = HUNK_RE.exec(raw);
      if (m) {
        oldNum = Number(m[1]);
        newNum = Number(m[2]);
      }
      inHunk = true;
      items.push({ type: "hunk", header: raw });
      continue;
    }
    if (!inHunk) {
      if (HEADER_RE.test(raw)) continue;
      continue;
    }
    if (raw.startsWith("\\")) continue;

    if (raw.startsWith("+")) {
      added += 1;
      items.push({
        type: "line",
        line: {
          kind: "add",
          oldNum: null,
          newNum: newNum++,
          text: clipLine(raw.slice(1)),
          ...(gone.shift() === raw.slice(1) && { ending: true }),
        },
      });
    } else if (raw.startsWith("-")) {
      removed += 1;
      gone.push(raw.slice(1));
      items.push({
        type: "line",
        line: { kind: "del", oldNum: oldNum++, newNum: null, text: clipLine(raw.slice(1)) },
      });
    } else {
      const text = raw.startsWith(" ") ? raw.slice(1) : raw;
      items.push({
        type: "line",
        line: { kind: "ctx", oldNum: oldNum++, newNum: newNum++, text: clipLine(text) },
      });
    }
  }

  return { items, added, removed };
}

/** Pairs consecutive deletions and additions into side-by-side rows. */
export function buildSplit(items: readonly DiffItem[]): SplitItem[] {
  const out: SplitItem[] = [];
  let i = 0;
  while (i < items.length) {
    const it = items[i];
    if (it.type === "hunk") {
      out.push(it);
      i += 1;
      continue;
    }
    if (it.line.kind === "ctx") {
      out.push({ type: "pair", left: it.line, right: it.line });
      i += 1;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < items.length) {
      const cur = items[i];
      if (cur.type !== "line" || cur.line.kind !== "del") break;
      dels.push(cur.line);
      i += 1;
    }
    while (i < items.length) {
      const cur = items[i];
      if (cur.type !== "line" || cur.line.kind !== "add") break;
      adds.push(cur.line);
      i += 1;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k += 1) {
      out.push({ type: "pair", left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return out;
}
