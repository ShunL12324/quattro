import "./work.css";

import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";
import { Button } from "./controls.tsx";

/** How a piece of work stands. Its shape tells it as well as its light. */
export type Stage = "waiting" | "asking" | "doing" | "review" | "done";

/** One bead for each piece of work, in their order. `label` says it in words. */
export function Beads(p: { stages: Stage[]; label: string }) {
  const shown = p.stages.length > 12 ? p.stages.slice(0, 8) : p.stages;
  return (
    <span className="beads" role="img" aria-label={p.label} title={p.label}>
      {shown.map((stage, i) => (
        <i className="bead" key={i} data-stage={stage} />
      ))}
      {shown.length < p.stages.length && <small className="clip">+{p.stages.length - shown.length}</small>}
    </span>
  );
}

/** What was changed: `files` in words ("3 files"), then optional lines. Interactive when `onOpen` is given. */
export function Change(p: { files: string; added?: number; removed?: number; label?: string; onOpen?: () => void }) {
  const counts =
    p.added !== undefined && p.removed !== undefined ? (
      <span>
        <ins>+{p.added}</ins> <del>−{p.removed}</del>
      </span>
    ) : null;
  const summary = p.added !== undefined && p.removed !== undefined ? `${p.files} +${p.added} −${p.removed}` : p.files;
  if (p.onOpen) {
    return (
      <button
        type="button"
        className="change"
        title={p.label ? `${p.label} · ${summary}` : summary}
        aria-label={p.label ? `${p.label}: ${summary}` : summary}
        onClick={p.onOpen}
      >
        <span>{p.files}</span>
        {counts}
        <svg className="change-arrow" aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none">
          <path d="M6 3 11 8 6 13" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    );
  }
  return (
    <span className="change" title={summary}>
      <span>{p.files}</span>
      {counts}
    </span>
  );
}

/**
 * A piece of work: one line when folded; a plate with its `Tree` and a reply `Writer` when open.
 * `who`: who does it and who looks on; `line`: how it ended, or its newest words, or what it waits for.
 */
export function Work(p: {
  face: Face;
  title: string;
  who: string;
  line?: string;
  stage: Stage;
  stageLabel?: string;
  fresh?: boolean;
  stopped?: boolean;
  action?: { label: string; onClick: () => void };
  error?: string;
  change?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <section className="work" data-stage={p.stage} data-open={p.open} data-stopped={p.stopped || undefined}>
      <div className="work-bar">
        <button
          type="button"
          className="work-head"
          data-fresh={!p.open && p.fresh}
          aria-expanded={p.open}
          onClick={p.onToggle}
        >
          <Avatar face={p.face} size={p.open ? 36 : 28} />
          <span className="work-name">
            <b className="clip" title={p.title}>
              {p.title}
            </b>
            <small className="clip" title={p.who}>
              {p.who}
            </small>
          </span>
          {p.line && (
            <span className="work-line clip" title={p.line}>
              {p.line}
            </span>
          )}
          {p.stageLabel && (
            <span className="work-stage">
              {!p.stopped && <i className="bead" aria-hidden="true" data-stage={p.stage} />}
              {p.stageLabel}
            </span>
          )}
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path d="M6 3 11 8 6 13" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {p.change}
        {p.action && (
          <Button tone="plain" onClick={p.action.onClick}>
            {p.action.label}
          </Button>
        )}
      </div>
      {p.error && (
        <p role="alert" className="work-error">
          {p.error}
        </p>
      )}
      {p.open && <div className="work-body">{p.children}</div>}
    </section>
  );
}

/** A piece of work beside the post; a click goes to it. `label`: its stage in words. */
export function Step(p: { title: string; stage: Stage; label: string; onOpen: () => void }) {
  const label = `${p.title} · ${p.label}`;
  return (
    <button type="button" className="step" data-stage={p.stage} title={label} aria-label={label} onClick={p.onOpen}>
      <i className="bead" aria-hidden="true" data-stage={p.stage} />
      <span className="clip">{p.title}</span>
    </button>
  );
}
