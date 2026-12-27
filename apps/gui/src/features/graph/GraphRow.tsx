// Commit graph row and topological SVG lane rail for GraphTab.
// GraphSvg is memoized on its row data so scrolling and hover updates avoid redrawing rail paths.
import { memo, type MouseEvent } from "react";

import { Avatar, Icon } from "../../design";
import { type GraphCommit, type Member } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { LANE_COLORS, type RowLayout } from "./layout";

const ROW_H = 44;
const MID = ROW_H / 2;
const LANE_W = 12;
const PAD_X = 6;
const MAX_DISPLAY_COLS = 6;

const laneStroke = (color: number) => `var(--graph-lane-${((color % LANE_COLORS) + LANE_COLORS) % LANE_COLORS})`;

export function GraphRow({
  commit,
  row,
  svgWidth,
  offsetY,
  isCurrent,
  authorMember,
  authorForm,
  onOpen,
  onContextMenu,
  onKeyboardMenu,
}: {
  commit: GraphCommit;
  row: RowLayout;
  svgWidth: number;
  offsetY: number;
  isCurrent: boolean;
  authorMember?: Member;
  authorForm?: string;
  onOpen: (commit: GraphCommit) => void;
  onContextMenu: (e: MouseEvent, commit: GraphCommit) => void;
  onKeyboardMenu: (commit: GraphCommit, pos: { x: number; y: number }) => void;
}) {
  const when = timeAgo(commit.committed_at);
  // a branch and its copy on the server at the same commit are one name
  const names = commit.refs.filter(
    (r) => r.kind !== "remote" || !commit.refs.some((o) => o.kind !== "remote" && r.name.endsWith(`/${o.name}`)),
  );

  return (
    <div
      role="button"
      tabIndex={0}
      className={`graph-row${commit.is_head ? " is-head" : ""}`}
      style={{ transform: `translateY(${offsetY}px)` }}
      aria-current={isCurrent ? "page" : undefined}
      onClick={() => onOpen(commit)}
      onKeyDown={(e) => {
        if (isContextMenuKey(e)) {
          e.preventDefault();
          onKeyboardMenu(commit, anchorFromElement(e.currentTarget));
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(commit);
        }
      }}
      onContextMenu={(e) => onContextMenu(e, commit)}
    >
      <GraphSvg row={row} isHead={!!commit.is_head} svgWidth={svgWidth} />
      <span className="graph-body">
        <span className="graph-top">
          <span className="graph-subject clip">{commit.subject}</span>
          {when && <span className="graph-time">{when}</span>}
        </span>
        <span className="graph-meta">
          {authorMember && <Avatar form={authorForm} seed={authorMember.name} size="sm" />}
          <span className="graph-author">{commit.author}</span>
          {names.length > 0 && (
            <span
              className="graph-refs"
              data-head={commit.is_head ? "true" : undefined}
              {...tip(names.map((r) => r.name).join("\n"), { clipped: true })}
            >
              <Icon name="branch" size={12} />
              <span className="clip">{names.map((r) => r.name).join(", ")}</span>
            </span>
          )}
        </span>
      </span>
    </div>
  );
}

const GraphSvg = memo(function GraphSvg({
  row,
  isHead,
  svgWidth,
}: {
  row: RowLayout;
  isHead: boolean;
  svgWidth: number;
}) {
  const x = (col: number) => PAD_X + Math.min(col, MAX_DISPLAY_COLS - 1) * LANE_W;
  const cx = x(row.col);
  const dotColor = laneStroke(row.color);

  return (
    <svg className="graph-svg" width={svgWidth} height={ROW_H} viewBox={`0 0 ${svgWidth} ${ROW_H}`} aria-hidden="true">
      {row.segments.map((seg) => {
        const segKey = `${seg.kind}:${seg.fromCol}:${seg.toCol}`;
        const x1 = x(seg.fromCol);
        const x2 = x(seg.toCol);
        const stroke = laneStroke(seg.color);
        if (seg.kind === "pass") {
          return <line key={segKey} className="graph-rail" x1={x1} y1={0} x2={x1} y2={ROW_H} stroke={stroke} />;
        }
        if (seg.kind === "in") {
          if (x1 === x2) {
            return <line key={segKey} className="graph-rail" x1={x1} y1={0} x2={x2} y2={MID} stroke={stroke} />;
          }
          return (
            <path
              key={segKey}
              className="graph-rail"
              d={`M ${x1} 0 C ${x1} ${MID * 0.55}, ${x2} ${MID * 0.45}, ${x2} ${MID}`}
              stroke={stroke}
            />
          );
        }
        if (x1 === x2) {
          return <line key={segKey} className="graph-rail" x1={x1} y1={MID} x2={x2} y2={ROW_H} stroke={stroke} />;
        }
        return (
          <path
            key={segKey}
            className="graph-rail"
            d={`M ${x1} ${MID} C ${x1} ${MID + MID * 0.55}, ${x2} ${MID + MID * 0.45}, ${x2} ${ROW_H}`}
            stroke={stroke}
          />
        );
      })}
      {isHead && <circle className="graph-head-ring" cx={cx} cy={MID} r={6.5} stroke={dotColor} />}
      {row.isMerge ? (
        <circle className="graph-dot graph-dot--merge" cx={cx} cy={MID} r={4} stroke={dotColor} />
      ) : (
        <circle className="graph-dot" cx={cx} cy={MID} r={3.5} fill={dotColor} />
      )}
    </svg>
  );
});
