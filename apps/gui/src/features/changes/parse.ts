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

const FILE_HEAD = /^(index |new file|deleted file|similarity|rename |old mode|new mode)/;
const DIFF_GIT_RE = /^diff --git a\/(.+?) b\/(.+)$/;
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/;
const TRUNCATED_LINE = "… (diff truncated)";

/** Strips optional quotes git adds around paths with escapes/spaces. */
function cleanPath(p: string): string {
  const trimmed = p.trim();
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}

/** Parses a unified diff into file headers, hunk headers and numbered lines; what stands before the first header is left out. */
export function parseDiff(text: string): ParsedDiff {
  let truncated = false;
  let body = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  if (body === TRUNCATED_LINE) {
    truncated = true;
    body = "";
  } else if (body.endsWith(`\n${TRUNCATED_LINE}`)) {
    truncated = true;
    body = body.slice(0, -TRUNCATED_LINE.length - 1);
  }

  const items: DiffItem[] = [];
  let added = 0;
  let removed = 0;
  let files = 0;
  let oldNum = 1;
  let newNum = 1;
  let oldRem = 0;
  let newRem = 0;
  let seenDiff = false;
  let inHunk = false;
  let pendingFile: string | null = null;
  let emittedFile = false;

  const emitFile = (path: string) => {
    files++;
    items.push({ type: "file", path });
    emittedFile = true;
    pendingFile = null;
  };

  if (!body) return { items, added, removed, files, truncated };

  for (const raw of body.split("\n")) {
    // Inside a counted hunk, lines beginning with `--- ` or `+++ ` are deleted `-- ` / added `++ `
    // content lines, not file headers.
    if (inHunk && (oldRem > 0 || newRem > 0)) {
      if (raw.startsWith("\\")) continue;
      if (raw.startsWith("+") && newRem > 0) {
        added++;
        newRem--;
        items.push({ type: "line", line: { kind: "add", oldNum: null, newNum: newNum++, text: raw.slice(1) } });
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (raw.startsWith("-") && oldRem > 0) {
        removed++;
        oldRem--;
        items.push({ type: "line", line: { kind: "del", oldNum: oldNum++, newNum: null, text: raw.slice(1) } });
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if ((raw.startsWith(" ") || raw === "") && oldRem > 0 && newRem > 0) {
        oldRem--;
        newRem--;
        const content = raw.startsWith(" ") ? raw.slice(1) : raw;
        items.push({ type: "line", line: { kind: "ctx", oldNum: oldNum++, newNum: newNum++, text: content } });
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
    }

    const isDiffStart =
      raw.startsWith("diff ") ||
      raw.startsWith("--- ") ||
      raw.startsWith("+++ ") ||
      raw.startsWith("@@") ||
      raw.startsWith("Binary files ");

    if (!seenDiff) {
      if (!isDiffStart) continue;
      seenDiff = true;
    }

    if (raw.startsWith("diff ")) {
      inHunk = false;
      oldRem = 0;
      newRem = 0;
      emittedFile = false;
      const m = DIFF_GIT_RE.exec(raw);
      pendingFile = m ? cleanPath(m[2] || m[1]) : null;
      continue;
    }
    if (raw.startsWith("--- ")) {
      inHunk = false;
      oldRem = 0;
      newRem = 0;
      const p = cleanPath(raw.slice(4));
      if (p !== "/dev/null") pendingFile = p.replace(/^a\//, "");
      continue;
    }
    if (raw.startsWith("+++ ")) {
      inHunk = false;
      oldRem = 0;
      newRem = 0;
      const p = cleanPath(raw.slice(4));
      if (p !== "/dev/null") emitFile(p.replace(/^b\//, ""));
      else if (pendingFile) emitFile(pendingFile);
      continue;
    }
    if (raw.startsWith("Binary files ")) {
      inHunk = false;
      oldRem = 0;
      newRem = 0;
      if (!emittedFile && pendingFile) emitFile(pendingFile);
      continue;
    }
    if (FILE_HEAD.test(raw) || raw.startsWith("\\")) continue;

    if (raw.startsWith("@@")) {
      if (!emittedFile && pendingFile) emitFile(pendingFile);
      const m = HUNK_RE.exec(raw);
      if (m) {
        oldNum = Number(m[1]);
        oldRem = m[2] !== undefined ? Number(m[2]) : 1;
        newNum = Number(m[3]);
        newRem = m[4] !== undefined ? Number(m[4]) : 1;
      } else {
        oldRem = 0;
        newRem = 0;
      }
      inHunk = true;
      items.push({ type: "hunk", header: raw });
      continue;
    }

    if (!inHunk) continue;

    if (raw.startsWith("+")) {
      added++;
      items.push({ type: "line", line: { kind: "add", oldNum: null, newNum: newNum++, text: raw.slice(1) } });
    } else if (raw.startsWith("-")) {
      removed++;
      items.push({ type: "line", line: { kind: "del", oldNum: oldNum++, newNum: null, text: raw.slice(1) } });
    } else {
      const content = raw.startsWith(" ") ? raw.slice(1) : raw;
      items.push({ type: "line", line: { kind: "ctx", oldNum: oldNum++, newNum: newNum++, text: content } });
    }
  }
  return { items, added, removed, files, truncated };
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
