// Read-only unified / side-by-side diff viewer (「银雕」 design-next/work.js diffView + diffTable):
// 差异 shows removed and added lines with line numbers, 修改前 and 修改后 show one side with hunk
// separators, and 统一 / 并排 switches between inline and side-by-side layout. Large diffs render
// capped at MAX_INITIAL_ROWS with an on-demand "Show all" expansion (lib:frontend-pitfalls §7).
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Commit, errorText } from "../../lib/api";
import { KindIcon } from "../../ui/KindIcon";
import { Seg } from "../../ui/Seg";
import { buildSplit, type DiffLine, filterSide, type ParsedDiff, parseDiff } from "./parse";

type Mode = "compare" | "before" | "after";
type Layout = "unified" | "split";

const MAX_INITIAL_ROWS = 400;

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

export function Diff({
  text,
  parsed: preParsed,
  defaultSplit = false,
}: {
  text?: string;
  parsed?: ParsedDiff;
  defaultSplit?: boolean;
}) {
  const { t } = useTranslation("changes");
  const fallbackParsed = useMemo(() => (preParsed ? null : parseDiff(text ?? "")), [preParsed, text]);
  const parsed = preParsed ?? fallbackParsed!;
  const [mode, setMode] = useState<Mode>("compare");
  const [layout, setLayout] = useState<Layout>(defaultSplit ? "split" : "unified");
  const [expandedFor, setExpandedFor] = useState<ParsedDiff | null>(null);
  const showAll = expandedFor === parsed;

  const hasChanges = parsed.added > 0 || parsed.removed > 0;
  const showFileHeads = parsed.files > 1;

  const singleLines = useMemo(() => {
    if (mode === "compare") return [];
    return filterSide(parsed.items, mode, showFileHeads);
  }, [parsed.items, mode, showFileHeads]);

  const splitItems = useMemo(() => {
    if (mode !== "compare" || layout !== "split") return [];
    return buildSplit(parsed.items);
  }, [parsed.items, mode, layout]);

  const hasLines = parsed.items.some((it) => it.type === "line");

  if (!hasLines) {
    return (
      <div className="diff-placeholder" data-state="clean" role="status">
        <Icon name="done" size={18} />
        <span>{t("noDiff")}</span>
      </div>
    );
  }

  const sideBySide = mode === "compare" && layout === "split" && hasChanges;
  const hasSingleContent = singleLines.some((it) => it.type === "line");

  const activeRows = mode !== "compare" ? singleLines : sideBySide ? splitItems : parsed.items;
  const capped = !showAll && activeRows.length > MAX_INITIAL_ROWS;
  const visibleRows = capped ? activeRows.slice(0, MAX_INITIAL_ROWS) : activeRows;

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
              {(visibleRows as typeof singleLines).map((it, idx) =>
                it.type === "file" ? (
                  <div key={idx} className="diff-file-head">
                    {it.path}
                  </div>
                ) : it.type === "hunk" ? (
                  <div key={idx} className="diff-hunk">
                    {it.header}
                  </div>
                ) : (
                  <div key={idx} className="diff-line">
                    <span>{mode === "before" ? (it.line.oldNum ?? "") : (it.line.newNum ?? "")}</span>
                    <i />
                    <pre>{it.line.text || " "}</pre>
                  </div>
                ),
              )}
            </div>
          ) : (
            <div className="diff-placeholder-empty">{t("noFileInVersion")}</div>
          )
        ) : sideBySide ? (
          <div className="diff-lines split">
            {(visibleRows as typeof splitItems).map((it, idx) =>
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
            {(visibleRows as typeof parsed.items).map((it, idx) =>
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

      {capped && (
        <div className="diff-more">
          <button type="button" className="btn mini" onClick={() => setExpandedFor(parsed)}>
            {t("showAllLines", { count: activeRows.length })}
          </button>
        </div>
      )}

      {parsed.truncated && <small className="diff-truncated">{t("truncated")}</small>}
    </div>
  );
}

/** Reader-ready diff surface: branch bar, title + counts, preamble/commit log, and Diff / loading / error states. */
export function DiffView({
  branch,
  base,
  status,
  title,
  sub,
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
  sub?: string;
  filePath?: string;
  commits?: Commit[];
  aheadLabel?: string;
  text: string | undefined;
  error: unknown;
  onRetry?: () => void;
  defaultSplit?: boolean;
}) {
  const { t } = useTranslation(["changes", "common"]);
  const parsed = useMemo(() => (text !== undefined ? parseDiff(text) : null), [text]);
  const lineCount = useMemo(() => {
    if (!parsed) return 0;
    return parsed.items.filter((it) => it.type === "line" && it.line.kind !== "del").length;
  }, [parsed]);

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

  if (parsed === null) {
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
          <h1 className={`diff-heading clip ${filePath ? "mono" : ""}`}>{title}</h1>
          {(parsed.added > 0 || parsed.removed > 0) && (
            <span className="change-counts">
              {parsed.added > 0 && <small className="chg-add">+{parsed.added}</small>}
              {parsed.removed > 0 && <small className="chg-del">−{parsed.removed}</small>}
            </span>
          )}
          {lineCount > 0 && <span className="meta">{t("lines", { count: lineCount })}</span>}
        </div>
      )}

      {sub && <small className="diff-sub">{sub}</small>}

      {parsed.preamble.length > 0 && (
        <div className="diff-preamble">
          {parsed.preamble.map((line, i) => (
            <span key={i} className={i === 0 ? "diff-preamble-lead" : "meta"}>
              {line}
            </span>
          ))}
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

      <Diff parsed={parsed} defaultSplit={defaultSplit} />
    </div>
  );
}
