import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";

/** How a piece of work stands. Its shape tells it as well as its light. */
export type Stage = "waiting" | "doing" | "review" | "done";

/** One bead for each piece of work, in their order. `label` says it in words. */
export function Beads(p: { stages: Stage[]; label: string }) {
  return (
    <span className="beads" role="img" aria-label={p.label} title={p.label}>
      {p.stages.map((stage, i) => (
        <i key={i} data-stage={stage} />
      ))}
    </span>
  );
}

/** What was changed: `files` in words ("3 files"), then lines. */
export function Change(p: { files: string; added: number; removed: number }) {
  return (
    <span className="change">
      {p.files} <ins>+{p.added}</ins> <del>−{p.removed}</del>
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
  change?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <section className="work" data-stage={p.stage} data-open={p.open}>
      <button type="button" aria-expanded={p.open} onClick={p.onToggle}>
        <Avatar face={p.face} size={p.open ? 36 : 28} />
        <span>
          <b className="clip" title={p.title}>
            {p.title}
          </b>
          <small className="clip" title={p.who}>
            {p.who}
          </small>
        </span>
        <span className="clip" title={p.line}>
          {p.line}
        </span>
        {p.change}
      </button>
      {p.open && p.children}
    </section>
  );
}

/** A piece of work beside the post; a click goes to it. `label`: its stage in words. */
export function Step(p: { title: string; stage: Stage; label: string; onOpen: () => void }) {
  return (
    <button type="button" className="step" data-stage={p.stage} title={`${p.title} · ${p.label}`} onClick={p.onOpen}>
      <i />
      <span className="clip">{p.title}</span>
      <small>{p.label}</small>
    </button>
  );
}
