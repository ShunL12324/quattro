// Read-only diff viewer: removed and added lines in one column or side by side, or the file as it was before or
// after with hunk separators; which of these is chosen in the page's menu (DiffReader.tsx). Large diffs render
// capped at MAX_INITIAL_ROWS with an on-demand "Show all" expansion (lib:frontend-pitfalls §7).
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PaneState } from "../../ui/PaneState";
import { buildSplit, type DiffLine, filterSide, type ParsedDiff, type View } from "./parse";

/** What the lines after a gap belong to, as git names it (`@@ -1,2 +3,4 @@ name`): the numbers stand beside them. */
const place = (header: string) => header.replace(/^@@[^@]*@@ ?/, "");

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

/** `names`: a single file is named over its lines too (several always are). */
export function Diff({ parsed, view, names }: { parsed: ParsedDiff; view: View; names: boolean }) {
  const { t } = useTranslation("changes");
  const side = view === "before" || view === "after" ? view : null;
  const [expandedFor, setExpandedFor] = useState<ParsedDiff | null>(null);
  const showAll = expandedFor === parsed;

  const hasChanges = parsed.added > 0 || parsed.removed > 0;
  const showFileHeads = names || parsed.files > 1;

  const singleLines = useMemo(() => {
    if (!side) return [];
    return filterSide(parsed.items, side, showFileHeads);
  }, [parsed.items, side, showFileHeads]);

  const splitItems = useMemo(() => {
    if (view !== "split") return [];
    return buildSplit(parsed.items);
  }, [parsed.items, view]);

  const hasLines = parsed.items.some((it) => it.type === "line");

  if (!hasLines) {
    // (a picture or another file git cannot show by lines still has its name)
    const named = showFileHeads ? parsed.items.filter((it) => it.type === "file") : [];
    return (
      <>
        {named.length > 0 && (
          <div className="diff-scroll">
            <div className="diff-lines">
              {named.map((it) => (
                <div key={it.path} className="diff-file-head">
                  {it.path}
                </div>
              ))}
            </div>
          </div>
        )}
        <PaneState text={t("noDiff")} />
      </>
    );
  }

  const sideBySide = view === "split" && hasChanges;
  const hasSingleContent = singleLines.some((it) => it.type === "line");

  const activeRows = side ? singleLines : sideBySide ? splitItems : parsed.items;
  const capped = !showAll && activeRows.length > MAX_INITIAL_ROWS;
  const visibleRows = capped ? activeRows.slice(0, MAX_INITIAL_ROWS) : activeRows;

  return (
    <div className="diff-view">
      <div className="diff-scroll">
        {side ? (
          hasSingleContent ? (
            <div className="diff-lines">
              {(visibleRows as typeof singleLines).map((it, idx) =>
                it.type === "file" ? (
                  // eslint-disable-next-line @eslint-react/no-array-index-key -- static parsed diff; Show all only appends at the end and rows hold no state
                  <div key={idx} className="diff-file-head">
                    {it.path}
                  </div>
                ) : it.type === "hunk" ? (
                  // eslint-disable-next-line @eslint-react/no-array-index-key -- static parsed diff; Show all only appends at the end and rows hold no state
                  <div key={idx} className="diff-hunk">
                    {place(it.header)}
                  </div>
                ) : (
                  // eslint-disable-next-line @eslint-react/no-array-index-key -- static parsed diff; Show all only appends at the end and rows hold no state
                  <div key={idx} className="diff-line">
                    <span>{side === "before" ? (it.line.oldNum ?? "") : (it.line.newNum ?? "")}</span>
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
                  // eslint-disable-next-line @eslint-react/no-array-index-key -- static parsed diff; Show all only appends at the end and rows hold no state
                  <div key={idx} className="diff-file-head">
                    {it.path}
                  </div>
                ) : null
              ) : it.type === "hunk" ? (
                // eslint-disable-next-line @eslint-react/no-array-index-key -- static parsed diff; Show all only appends at the end and rows hold no state
                <div key={idx} className="diff-hunk">
                  {place(it.header)}
                </div>
              ) : (
                // eslint-disable-next-line @eslint-react/no-array-index-key -- static parsed diff; Show all only appends at the end and rows hold no state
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
                  // eslint-disable-next-line @eslint-react/no-array-index-key -- static parsed diff; Show all only appends at the end and rows hold no state
                  <div key={idx} className="diff-file-head">
                    {it.path}
                  </div>
                ) : null
              ) : it.type === "hunk" ? (
                // eslint-disable-next-line @eslint-react/no-array-index-key -- static parsed diff; Show all only appends at the end and rows hold no state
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
