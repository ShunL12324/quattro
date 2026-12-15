// Read-only unified / side-by-side diff viewer (「银雕」 design-next/work.js diffView + diffTable):
// 差异 shows removed and added lines with line numbers, 修改前 and 修改后 show one side as plain text,
// and 统一 / 并排 switches between inline and side-by-side layout.
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Commit, errorText } from "../../lib/api";
import { KindIcon } from "../../ui/KindIcon";
import { Seg } from "../../ui/Seg";

type Mode = "compare" | "before" | "after";
type Layout = "unified" | "split";

export interface DiffLine {
  kind: "ctx" | "del" | "add";
  oldNum: number | null;
  newNum: number | null;
  text: string;
}

export type DiffItem =
  | { type: "file"; path: string }
  | { type: "hunk"; header: string }
  | { type: "line"; line: DiffLine };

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

type SplitItem =
  | { type: "file"; path: string }
  | { type: "hunk"; header: string }
  | { type: "pair"; left: DiffLine | null; right: DiffLine | null };

/** Groups consecutive deletions and additions into side-by-side pairs. */
function buildSplit(items: DiffItem[]): SplitItem[] {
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

function renderLine(line: DiffLine | null, side: "unified" | "left" | "right", key: string | number) {
  if (!line) {
    return (
      <div key={key} className="diff-line empty">
        <span />
        <i />
        <pre> </pre>
      </div>
    );
  }
  const num = side === "left" ? line.oldNum : side === "right" ? line.newNum : (line.newNum ?? line.oldNum);
  const cls = line.kind === "del" ? "del" : line.kind === "add" ? "ins" : "";
  const sign = line.kind === "del" ? "−" : line.kind === "add" ? "+" : "";
  return (
    <div key={key} className={`diff-line ${cls}`}>
      <span>{num ?? ""}</span>
      <i>{sign}</i>
      <pre>{line.text || " "}</pre>
    </div>
  );
}

export function Diff({ text, defaultSplit = false }: { text: string; defaultSplit?: boolean }) {
  const { t } = useTranslation("changes");
  const parsed = useMemo(() => parseDiff(text), [text]);
  const [mode, setMode] = useState<Mode>("compare");
  const [layout, setLayout] = useState<Layout>(defaultSplit ? "split" : "unified");

  const hasChanges = parsed.added > 0 || parsed.removed > 0;
  const showFileHeads = parsed.files > 1;

  const singleLines = useMemo(() => {
    if (mode === "compare") return [];
    const want = mode === "before" ? "del" : "add";
    return parsed.items.filter(
      (it) =>
        (it.type === "file" && showFileHeads) ||
        (it.type === "line" && (it.line.kind === "ctx" || it.line.kind === want)),
    );
  }, [parsed.items, mode, showFileHeads]);

  const splitItems = useMemo(() => {
    if (mode !== "compare" || layout !== "split") return [];
    return buildSplit(parsed.items);
  }, [parsed.items, mode, layout]);

  if (!text.trim()) {
    return (
      <div className="diff-placeholder" data-state="clean" role="status">
        <Icon name="done" size={18} />
        <span>{t("noDiff")}</span>
      </div>
    );
  }

  const sideBySide = mode === "compare" && layout === "split" && hasChanges;
  const hasSingleContent = singleLines.some((it) => it.type === "line");

  return (
    <div className="diff-view">
      <div className="diff-options">
        <Seg<Mode>
          small
          value={mode}
          onChange={setMode}
          options={[
            { value: "compare", label: t("mode.compare") },
            { value: "before", label: t("mode.before") },
            { value: "after", label: t("mode.after") },
          ]}
        />
        {mode === "compare" && hasChanges && (
          <Seg<Layout>
            small
            className="diff-layout-seg"
            value={layout}
            onChange={setLayout}
            options={[
              { value: "unified", label: t("join") },
              { value: "split", label: t("split") },
            ]}
          />
        )}
      </div>

      <div className="diff-scroll">
        {mode !== "compare" ? (
          hasSingleContent ? (
            <div className="diff-lines">
              {singleLines.map((it, idx) =>
                it.type === "file" ? (
                  <div key={idx} className="diff-file-head">
                    {it.path}
                  </div>
                ) : it.type === "line" ? (
                  <div key={idx} className="diff-line">
                    <span>{mode === "before" ? (it.line.oldNum ?? "") : (it.line.newNum ?? "")}</span>
                    <i />
                    <pre>{it.line.text || " "}</pre>
                  </div>
                ) : null,
              )}
            </div>
          ) : (
            <div className="diff-placeholder-empty">{t("noFileInVersion")}</div>
          )
        ) : sideBySide ? (
          <div className="diff-lines split">
            {splitItems.map((it, idx) =>
              it.type === "file" ? (
                showFileHeads ? (
                  <div key={idx} className="diff-file-head">
                    {it.path}
                  </div>
                ) : null
              ) : it.type === "hunk" ? (
                <div key={idx} className="diff-hunk">
                  {it.header}
                </div>
              ) : (
                <div key={idx} className="diff-split-row">
                  {renderLine(it.left, "left", `l-${idx}`)}
                  {renderLine(it.right, "right", `r-${idx}`)}
                </div>
              ),
            )}
          </div>
        ) : (
          <div className="diff-lines">
            {parsed.items.map((it, idx) =>
              it.type === "file" ? (
                showFileHeads ? (
                  <div key={idx} className="diff-file-head">
                    {it.path}
                  </div>
                ) : null
              ) : it.type === "hunk" ? (
                <div key={idx} className="diff-hunk">
                  {it.header}
                </div>
              ) : (
                renderLine(it.line, "unified", idx)
              ),
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Reader-ready diff surface: branch bar, title + counts, optional commit log, and Diff / loading / error states. */
export function DiffView({
  branch,
  base,
  status,
  title,
  filePath,
  commits,
  aheadLabel,
  text,
  error,
  onRetry,
  defaultSplit,
}: {
  branch?: string;
  base?: string | null;
  status?: ReactNode;
  title?: string;
  filePath?: string;
  commits?: Commit[];
  aheadLabel?: string;
  text: string | undefined;
  error: unknown;
  onRetry?: () => void;
  defaultSplit?: boolean;
}) {
  const { t } = useTranslation(["changes", "common"]);
  const stats = useMemo(() => (text ? parseDiff(text) : null), [text]);
  const lineCount = useMemo(() => {
    if (!stats) return 0;
    return stats.items.filter((it) => it.type === "line" && it.line.kind !== "del").length;
  }, [stats]);

  if (error) {
    return (
      <div className="diff-placeholder" data-state="error" role="alert">
        <Icon name="warning" size={18} />
        <span className="fill">{t("readFailed", { error: errorText(error) })}</span>
        {onRetry && (
          <button type="button" className="btn mini" onClick={onRetry}>
            {t("common:action.retry")}
          </button>
        )}
      </div>
    );
  }

  if (text === undefined) {
    return (
      <div className="diff-placeholder" data-state="loading" role="status">
        <Icon name="stage-active" size={18} />
        <span>{t("loading")}</span>
      </div>
    );
  }

  return (
    <div className="diff-view">
      {(branch || status) && (
        <div className="branch-info">
          {branch && (
            <span className="branch-path">
              <Icon name="branch" size={14} />
              <span className="clip">{branch}</span>
              {base && (
                <>
                  <Icon name="chevron-right" size={12} />
                  <span className="clip">{base}</span>
                </>
              )}
            </span>
          )}
          {status}
        </div>
      )}

      {title && (
        <div className="diff-title">
          {filePath ? <KindIcon name={filePath} /> : <Icon name="branch" size={16} />}
          <b className="clip">{title}</b>
          {stats && (stats.added > 0 || stats.removed > 0) && (
            <span className="change-counts">
              {stats.added > 0 && <small className="chg-add">+{stats.added}</small>}
              {stats.removed > 0 && <small className="chg-del">−{stats.removed}</small>}
            </span>
          )}
          {lineCount > 0 && <span className="meta">{t("lines", { count: lineCount })}</span>}
        </div>
      )}

      {commits && commits.length > 0 && aheadLabel && (
        <details className="commit-log">
          <summary>{aheadLabel}</summary>
          {commits.map((c) => (
            <div key={c.sha} className="commit-row">
              <Icon name="branch" size={14} />
              <code className="commit-sha">{c.sha}</code>
              <span className="commit-subject clip">{c.subject}</span>
            </div>
          ))}
        </details>
      )}

      <Diff text={text} defaultSplit={defaultSplit} />
    </div>
  );
}
