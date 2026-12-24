import { type ReactNode, useId, useMemo, useState } from "react";

import { Button, Tool } from "./controls.tsx";
import { buildSplit, type DiffLine, parsePatch } from "./diff.ts";
import { Notice } from "./form.tsx";
import { Empty } from "./frame.tsx";
import { Layer } from "./layer.tsx";

export type ChangeKind = "added" | "changed" | "removed";
export type DiffLayout = "unified" | "split";

const KIND_LETTER: Record<ChangeKind, string> = {
  added: "A",
  changed: "M",
  removed: "D",
};

const INITIAL_DIFF_ROWS = 400;
const MORE_DIFF_ROWS = 600;

function splitPath(filePath: string): { name: string; dir: string } {
  const slash = filePath.lastIndexOf("/");
  if (slash < 0) return { name: filePath, dir: "" };
  return { name: filePath.slice(slash + 1), dir: filePath.slice(0, slash) };
}

/**
 * Wide sheet over the page for inspecting changed files and their diffs.
 * Keeps window buttons accessible and restores focus on close (via `Layer`).
 */
export function ChangesSheet(p: {
  title: string;
  summary?: ReactNode;
  tools?: ReactNode;
  closeLabel: string;
  filesToggleLabel?: string;
  filesOpen?: boolean;
  onToggleFiles?: () => void;
  onClose: () => void;
  files?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <Layer className="changes-sheet" labelledBy={titleId} onClose={p.onClose}>
      <header className="changes-head">
        <div className="changes-title">
          {p.files && p.onToggleFiles && (
            <span className="changes-panel-toggle">
              <Tool icon="panel" label={p.filesToggleLabel ?? ""} onClick={p.onToggleFiles} />
            </span>
          )}
          <h3 id={titleId} className="clip" title={p.title}>
            {p.title}
          </h3>
          {p.summary}
        </div>
        <div className="changes-tools">
          {p.tools}
          <Tool icon="close" label={p.closeLabel} onClick={p.onClose} />
        </div>
      </header>
      <div className="changes-body" data-single={!p.files || undefined} data-files-open={p.filesOpen || undefined}>
        {p.files && <aside className="changes-sidebar">{p.files}</aside>}
        <section className="changes-main">{p.children}</section>
      </div>
    </Layer>
  );
}

/** Left file list pane with optional filter at top and progressive scroll loading. */
export function ChangeFileList(p: {
  filter?: ReactNode;
  footer?: ReactNode;
  onNearEnd?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="changes-list">
      {p.filter && <div className="changes-filter">{p.filter}</div>}
      <div
        className="changes-scroll"
        onScroll={(e) => {
          if (!p.onNearEnd) return;
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) p.onNearEnd();
        }}
      >
        {p.children}
        {p.footer && <div className="changes-list-footer">{p.footer}</div>}
      </div>
    </div>
  );
}

/** One changed file in the list. */
export function ChangeFileRow(p: {
  path: string;
  kind: ChangeKind;
  kindLabel: string;
  added: number;
  removed: number;
  typeTag?: string;
  selected?: boolean;
  onSelect: () => void;
}) {
  const { name, dir } = splitPath(p.path);
  return (
    <button
      type="button"
      className="change-file"
      aria-current={p.selected ? "true" : undefined}
      title={p.path}
      onClick={p.onSelect}
    >
      <span className="change-kind" data-kind={p.kind} title={p.kindLabel} aria-label={p.kindLabel}>
        {KIND_LETTER[p.kind]}
      </span>
      <span className="change-file-info">
        <span className="change-file-top">
          <b className="clip">{name}</b>
          <span className="change-file-counts">
            {p.typeTag ? (
              <small>{p.typeTag}</small>
            ) : (
              <>
                {p.added > 0 && <ins>+{p.added}</ins>}
                {p.removed > 0 && <del>−{p.removed}</del>}
              </>
            )}
          </span>
        </span>
        {dir && <small className="change-file-dir clip">{dir}</small>}
      </span>
    </button>
  );
}

/** Header + scrollable surface for the currently selected file. */
export function ChangeDetail(p: {
  path: string;
  kind: ChangeKind;
  kindLabel: string;
  added?: number;
  removed?: number;
  tools?: ReactNode;
  /** Above the lines and always in sight, such as why they could not be read anew. */
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="change-detail">
      <header className="change-detail-head">
        <span className="change-kind" data-kind={p.kind} title={p.kindLabel} aria-label={p.kindLabel}>
          {KIND_LETTER[p.kind]}
        </span>
        <code className="clip" title={p.path}>
          {p.path}
        </code>
        {p.added !== undefined && p.removed !== undefined && (p.added > 0 || p.removed > 0) && (
          <span className="change-file-counts">
            {p.added > 0 && <ins>+{p.added}</ins>}
            {p.removed > 0 && <del>−{p.removed}</del>}
          </span>
        )}
        {p.tools && <div className="change-detail-tools">{p.tools}</div>}
      </header>
      {p.note}
      <div className="change-detail-body">{p.children}</div>
    </div>
  );
}

function LineText({ line, endingNote }: { line: DiffLine; endingNote?: string }) {
  return (
    <pre>
      {line.text || " "}
      {line.ending && endingNote && <small>{endingNote}</small>}
    </pre>
  );
}

function renderSplitCell(line: DiffLine | null, side: "left" | "right", endingNote?: string) {
  if (!line) {
    return (
      <div className="diff-line" data-kind="empty">
        <span className="diff-num" />
        <i className="diff-sign" />
        <pre> </pre>
      </div>
    );
  }
  const num = side === "left" ? line.oldNum : line.newNum;
  const sign = line.kind === "del" ? "−" : line.kind === "add" ? "+" : "";
  return (
    <div className="diff-line" data-kind={line.kind}>
      <span className="diff-num">{num ?? ""}</span>
      <i className="diff-sign">{sign}</i>
      <LineText line={line} endingNote={endingNote} />
    </div>
  );
}

/**
 * Unified or side-by-side diff table for one file's patch.
 * Caps initial rendered rows so huge files stay responsive, with progressive expansion.
 */
export function DiffView(p: {
  patch: string;
  layout: DiffLayout;
  cut?: boolean;
  cutNote?: string;
  emptyNote: string;
  endingNote?: string;
  moreLabel?: (left: number) => string;
  allLabel?: (total: number) => string;
}) {
  const parsed = useMemo(() => parsePatch(p.patch), [p.patch]);
  const splitRows = useMemo(() => (p.layout === "split" ? buildSplit(parsed.items) : []), [p.layout, parsed.items]);
  // It holds for newer lines of the same file too; for another file, give another `key`.
  const [limit, setLimit] = useState(INITIAL_DIFF_ROWS);

  const hasLines = parsed.items.some((it) => it.type === "line");
  if (!hasLines) {
    return (
      <div className="diff-wrap">
        <Empty>{p.emptyNote}</Empty>
        {p.cut && p.cutNote && <Notice>{p.cutNote}</Notice>}
      </div>
    );
  }

  const rows = p.layout === "split" ? splitRows : parsed.items;
  const visibleCount = Math.min(limit, rows.length);
  const left = rows.length - visibleCount;

  return (
    <div className="diff-wrap">
      <div className="diff-well">
        {p.layout === "split" ? (
          <div className="diff-lines" data-layout="split">
            {splitRows.slice(0, visibleCount).map((it, idx) =>
              it.type === "hunk" ? (
                <div key={idx} className="diff-hunk">
                  {it.header}
                </div>
              ) : (
                <div key={idx} className="diff-split-row">
                  {renderSplitCell(it.left, "left")}
                  {renderSplitCell(it.right, "right", p.endingNote)}
                </div>
              ),
            )}
          </div>
        ) : (
          <div className="diff-lines" data-layout="unified">
            {parsed.items.slice(0, visibleCount).map((it, idx) =>
              it.type === "hunk" ? (
                <div key={idx} className="diff-hunk">
                  {it.header}
                </div>
              ) : (
                <div key={idx} className="diff-line" data-kind={it.line.kind}>
                  <span className="diff-num">{it.line.oldNum ?? ""}</span>
                  <span className="diff-num">{it.line.newNum ?? ""}</span>
                  <i className="diff-sign">{it.line.kind === "del" ? "−" : it.line.kind === "add" ? "+" : ""}</i>
                  <LineText line={it.line} endingNote={p.endingNote} />
                </div>
              ),
            )}
          </div>
        )}
      </div>

      {left > 0 && (
        <div className="diff-more">
          {p.moreLabel && <Button onClick={() => setLimit(visibleCount + MORE_DIFF_ROWS)}>{p.moreLabel(left)}</Button>}
          {p.allLabel && left > MORE_DIFF_ROWS && (
            <Button onClick={() => setLimit(rows.length)}>{p.allLabel(rows.length)}</Button>
          )}
        </div>
      )}

      {p.cut && p.cutNote && <Notice>{p.cutNote}</Notice>}
    </div>
  );
}

function ImagePane({
  src,
  label,
  brokenLabel,
  tone,
}: {
  src: string;
  label: string;
  brokenLabel: string;
  tone?: "old" | "new";
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const [size, setSize] = useState<{ src: string; w: number; h: number } | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const dims = size && size.src === src ? `${size.w} × ${size.h}` : null;
  return (
    <figure className="image-diff-pane" data-side={tone}>
      <figcaption>
        <span>{label}</span>
        {dims && <small>{dims}</small>}
      </figcaption>
      {broken === src ? (
        <Empty>{brokenLabel}</Empty>
      ) : (
        <button
          type="button"
          className="image-diff-stage"
          data-zoomed={zoomed || undefined}
          onClick={() => setZoomed((z) => !z)}
        >
          <img
            src={src}
            alt={label}
            onError={() => setBroken(src)}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                setSize({ src, w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
          />
        </button>
      )}
    </figure>
  );
}

/** Side-by-side (or single) image diff over a checkerboard well so transparent images stay clear in light & dark themes. */
export function ImageDiff(p: {
  oldSrc?: string | null;
  newSrc?: string | null;
  oldLabel: string;
  newLabel: string;
  loading?: boolean;
  loadingLabel: string;
  emptyLabel: string;
}) {
  if (p.loading) return <Empty>{p.loadingLabel}</Empty>;
  if (!p.oldSrc && !p.newSrc) return <Empty>{p.emptyLabel}</Empty>;
  return (
    <div className="image-diff">
      {p.oldSrc && <ImagePane src={p.oldSrc} label={p.oldLabel} brokenLabel={p.emptyLabel} tone="old" />}
      {p.newSrc && <ImagePane src={p.newSrc} label={p.newLabel} brokenLabel={p.emptyLabel} tone="new" />}
    </div>
  );
}
