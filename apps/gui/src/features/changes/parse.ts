// Pure unified-diff parser, side-by-side pairing, and Before/After filtering for Diff.tsx.
export interface DiffLine {
  kind: "ctx" | "del" | "add";
  oldNum: number | null;
  newNum: number | null;
  text: string;
}

export type DiffItem =
  { type: "file"; path: string } | { type: "hunk"; header: string } | { type: "line"; line: DiffLine };

export type SplitItem =
  | { type: "file"; path: string }
  | { type: "hunk"; header: string }
  | { type: "pair"; left: DiffLine | null; right: DiffLine | null };

export interface ParsedDiff {
  items: DiffItem[];
  added: number;
  removed: number;
  files: number;
  /** True when the daemon truncated the diff (`… (diff truncated)`). */
  truncated: boolean;
}

interface ParserState {
  items: DiffItem[];
  added: number;
  removed: number;
  files: number;
  oldNum: number;
  newNum: number;
  oldRem: number;
  newRem: number;
  seenDiff: boolean;
  inHunk: boolean;
  pendingFile: string | null;
  emittedFile: boolean;
}

const FILE_HEAD = /^(index |new file|deleted file|similarity|rename |old mode|new mode)/;
const DIFF_GIT_RE = /^diff --git a\/(.+?) b\/(.+)$/;
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/;
const TRUNCATED_LINE = "… (diff truncated)";

/** Strips optional quotes git adds around paths with escapes/spaces. */
function cleanPath(p: string): string {
  const trimmed = p.trim();
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}

function stripTruncated(text: string): { body: string; truncated: boolean } {
  const body = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  if (body === TRUNCATED_LINE) return { body: "", truncated: true };
  if (body.endsWith(`\n${TRUNCATED_LINE}`)) {
    return { body: body.slice(0, -TRUNCATED_LINE.length - 1), truncated: true };
  }
  return { body, truncated: false };
}

function emitFile(st: ParserState, path: string) {
  st.files++;
  st.items.push({ type: "file", path });
  st.emittedFile = true;
  st.pendingFile = null;
}

function resetHunk(st: ParserState) {
  st.inHunk = false;
  st.oldRem = 0;
  st.newRem = 0;
}

function isDiffStart(raw: string): boolean {
  return (
    raw.startsWith("diff ") ||
    raw.startsWith("--- ") ||
    raw.startsWith("+++ ") ||
    raw.startsWith("@@") ||
    raw.startsWith("Binary files ")
  );
}

/** Inside a counted hunk, lines beginning with `--- ` or `+++ ` are deleted `-- ` / added `++ `
 *  content lines, not file headers. Returns true if the line was consumed. */
function consumeCountedHunkLine(st: ParserState, raw: string): boolean {
  if (!st.inHunk || (st.oldRem <= 0 && st.newRem <= 0)) return false;
  if (raw.startsWith("\\")) return true;
  if (raw.startsWith("+") && st.newRem > 0) {
    st.added++;
    st.newRem--;
    st.items.push({ type: "line", line: { kind: "add", oldNum: null, newNum: st.newNum++, text: raw.slice(1) } });
  } else if (raw.startsWith("-") && st.oldRem > 0) {
    st.removed++;
    st.oldRem--;
    st.items.push({ type: "line", line: { kind: "del", oldNum: st.oldNum++, newNum: null, text: raw.slice(1) } });
  } else if ((raw.startsWith(" ") || raw === "") && st.oldRem > 0 && st.newRem > 0) {
    st.oldRem--;
    st.newRem--;
    const content = raw.startsWith(" ") ? raw.slice(1) : raw;
    st.items.push({ type: "line", line: { kind: "ctx", oldNum: st.oldNum++, newNum: st.newNum++, text: content } });
  } else {
    return false;
  }
  if (st.oldRem === 0 && st.newRem === 0) st.inHunk = false;
  return true;
}

function consumeFileHeader(st: ParserState, raw: string): boolean {
  if (raw.startsWith("diff ")) {
    resetHunk(st);
    st.emittedFile = false;
    const m = DIFF_GIT_RE.exec(raw);
    st.pendingFile = m ? cleanPath(m[2] || m[1]) : null;
    return true;
  }
  if (raw.startsWith("--- ")) {
    resetHunk(st);
    const p = cleanPath(raw.slice(4));
    if (p !== "/dev/null") st.pendingFile = p.replace(/^a\//, "");
    return true;
  }
  if (raw.startsWith("+++ ")) {
    resetHunk(st);
    const p = cleanPath(raw.slice(4));
    if (p !== "/dev/null") emitFile(st, p.replace(/^b\//, ""));
    else if (st.pendingFile) emitFile(st, st.pendingFile);
    return true;
  }
  if (raw.startsWith("Binary files ")) {
    resetHunk(st);
    if (!st.emittedFile && st.pendingFile) emitFile(st, st.pendingFile);
    return true;
  }
  return FILE_HEAD.test(raw) || raw.startsWith("\\");
}

function startHunk(st: ParserState, raw: string) {
  if (!st.emittedFile && st.pendingFile) emitFile(st, st.pendingFile);
  const m = HUNK_RE.exec(raw);
  if (m) {
    st.oldNum = Number(m[1]);
    st.oldRem = m[2] !== undefined ? Number(m[2]) : 1;
    st.newNum = Number(m[3]);
    st.newRem = m[4] !== undefined ? Number(m[4]) : 1;
  } else {
    st.oldRem = 0;
    st.newRem = 0;
  }
  st.inHunk = true;
  st.items.push({ type: "hunk", header: raw });
}

function consumeUncountedLine(st: ParserState, raw: string) {
  if (raw.startsWith("+")) {
    st.added++;
    st.items.push({ type: "line", line: { kind: "add", oldNum: null, newNum: st.newNum++, text: raw.slice(1) } });
  } else if (raw.startsWith("-")) {
    st.removed++;
    st.items.push({ type: "line", line: { kind: "del", oldNum: st.oldNum++, newNum: null, text: raw.slice(1) } });
  } else {
    const content = raw.startsWith(" ") ? raw.slice(1) : raw;
    st.items.push({ type: "line", line: { kind: "ctx", oldNum: st.oldNum++, newNum: st.newNum++, text: content } });
  }
}

/** Parses a unified diff into file headers, hunk headers and numbered lines; what stands before the first header is left out. */
export function parseDiff(text: string): ParsedDiff {
  const { body, truncated } = stripTruncated(text);
  const st: ParserState = {
    items: [],
    added: 0,
    removed: 0,
    files: 0,
    oldNum: 1,
    newNum: 1,
    oldRem: 0,
    newRem: 0,
    seenDiff: false,
    inHunk: false,
    pendingFile: null,
    emittedFile: false,
  };
  if (!body) return { items: st.items, added: 0, removed: 0, files: 0, truncated };

  for (const raw of body.split("\n")) {
    if (consumeCountedHunkLine(st, raw)) continue;
    if (!st.seenDiff) {
      if (!isDiffStart(raw)) continue;
      st.seenDiff = true;
    }
    if (consumeFileHeader(st, raw)) continue;
    if (raw.startsWith("@@")) {
      startHunk(st, raw);
      continue;
    }
    if (st.inHunk) consumeUncountedLine(st, raw);
  }
  return { items: st.items, added: st.added, removed: st.removed, files: st.files, truncated };
}

/** Filters parsed diff items for Before/After single-side view while preserving hunk separators. */
export function filterSide(items: DiffItem[], side: "before" | "after", showFileHeads: boolean): DiffItem[] {
  const want = side === "before" ? "del" : "add";
  const out: DiffItem[] = [];
  let pendingFile: DiffItem | null = null;
  let pendingHunk: DiffItem | null = null;

  for (const it of items) {
    if (it.type === "file") {
      pendingFile = showFileHeads ? it : null;
      pendingHunk = null;
      continue;
    }
    if (it.type === "hunk") {
      pendingHunk = it;
      continue;
    }
    if (it.line.kind === "ctx" || it.line.kind === want) {
      if (pendingFile) {
        out.push(pendingFile);
        pendingFile = null;
      }
      if (pendingHunk) {
        out.push(pendingHunk);
        pendingHunk = null;
      }
      out.push(it);
    }
  }
  return out;
}

/** Groups consecutive deletions and additions into side-by-side pairs. */
export function buildSplit(items: DiffItem[]): SplitItem[] {
  const out: SplitItem[] = [];
  let i = 0;
  while (i < items.length) {
    const it = items[i];
    if (it.type !== "line") {
      out.push(it);
      i++;
      continue;
    }
    if (it.line.kind === "ctx") {
      out.push({ type: "pair", left: it.line, right: it.line });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < items.length && items[i].type === "line" && (items[i] as { line: DiffLine }).line.kind === "del") {
      dels.push((items[i] as { line: DiffLine }).line);
      i++;
    }
    while (i < items.length && items[i].type === "line" && (items[i] as { line: DiffLine }).line.kind === "add") {
      adds.push((items[i] as { line: DiffLine }).line);
      i++;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      out.push({ type: "pair", left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return out;
}

/** The two versions in one column, side by side, or one of them alone. */
export const VIEWS = ["join", "split", "before", "after"] as const;
export type View = (typeof VIEWS)[number];

/** A new or a deleted file has one side only: there is nothing to compare. */
export const isOneSided = (d: ParsedDiff) =>
  (d.added === 0 || d.removed === 0) && d.items.every((it) => it.type !== "line" || it.line.kind !== "ctx");
