// Pure unified-diff parser and side-by-side pairing for Diff.tsx.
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

const FILE_HEAD = /^(diff |index |new file|deleted file|similarity|rename |old mode|new mode|Binary files)/;
const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)/;

/** Parses a unified diff into file headers, hunk headers, and numbered lines. */
export function parseDiff(text: string): { items: DiffItem[]; added: number; removed: number; files: number } {
  const items: DiffItem[] = [];
  let added = 0;
  let removed = 0;
  let files = 0;
  let oldNum = 1;
  let newNum = 1;

  for (const raw of text.replace(/\n$/, "").split("\n")) {
    if (raw.startsWith("+++ ")) {
      const path = raw.slice(4).replace(/^b\//, "");
      if (path !== "/dev/null") {
        files++;
        items.push({ type: "file", path });
      }
      continue;
    }
    if (raw.startsWith("--- ") || FILE_HEAD.test(raw) || raw.startsWith("\\")) continue;
    if (raw.startsWith("@@")) {
      const m = HUNK_RE.exec(raw);
      if (m) {
        oldNum = Number(m[1]);
        newNum = Number(m[2]);
      }
      items.push({ type: "hunk", header: raw });
      continue;
    }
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
  return { items, added, removed, files };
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
