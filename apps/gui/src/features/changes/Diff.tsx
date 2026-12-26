// Read-only unified / side-by-side diff viewer (「银雕」 design-next/work.js diffView + diffTable):
// 差异 shows removed and added lines with line numbers, 修改前 and 修改后 show one side with hunk
// separators, and 统一 / 并排 switches between inline and side-by-side layout. Large diffs render
// capped at MAX_INITIAL_ROWS with an on-demand "Show all" expansion (lib:frontend-pitfalls §7).
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PaneState } from "../../ui/PaneState";
import { Seg } from "../../ui/Seg";
import { buildSplit, type DiffLine, filterSide, type ParsedDiff, parseDiff } from "./parse";

/** What the lines after a gap belong to, as git names it (`@@ -1,2 +3,4 @@ name`): the numbers stand beside them. */
const place = (header: string) => header.replace(/^@@[^@]*@@ ?/, "");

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

  const oneSided =
    (parsed.added === 0 || parsed.removed === 0) &&
    parsed.items.every((it) => it.type !== "line" || it.line.kind !== "ctx");
  const hasLines = parsed.items.some((it) => it.type === "line");

  if (!hasLines) {
    return <PaneState text={t("noDiff")} />;
  }

  const sideBySide = mode === "compare" && layout === "split" && hasChanges;
  const hasSingleContent = singleLines.some((it) => it.type === "line");

  const activeRows = mode !== "compare" ? singleLines : sideBySide ? splitItems : parsed.items;
  const capped = !showAll && activeRows.length > MAX_INITIAL_ROWS;
  const visibleRows = capped ? activeRows.slice(0, MAX_INITIAL_ROWS) : activeRows;

  return (
    <div className="diff-view">
      {/* a new or a deleted file has one side only: there is nothing to switch */}
      {!oneSided && (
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
      )}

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
                    {place(it.header)}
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
                  {place(it.header)}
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
                  {place(it.header)}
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
