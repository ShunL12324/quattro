import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";
import { Beads, type Stage } from "./work.tsx";

/** The home page's column: the writer, then the groups. */
export function Home(p: { writer: ReactNode; children: ReactNode }) {
  return (
    <div data-home>
      {p.writer}
      {p.children}
    </div>
  );
}

/** Posts of one state. `done` is quieter. */
export function PostGroup(p: {
  title: string;
  count: number;
  tone: "doing" | "done";
  children: ReactNode;
  more?: ReactNode;
}) {
  return (
    <section data-tone={p.tone}>
      <h3>
        {p.title} <small>{p.count}</small>
      </h3>
      {p.children}
      {p.more}
    </section>
  );
}

/** One post in the list. `line` is its newest words, or its result when it is solved. */
export function PostRow(p: {
  face: Face;
  title: string;
  by?: string;
  line: string;
  working: Face[];
  /** Its pieces of work; left out when it was not split. */
  work?: { stages: Stage[]; label: string };
  section?: string;
  time: string;
  tone: "doing" | "done";
  /** Not at the core yet. */
  pending?: boolean;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="post-row" data-tone={p.tone} data-pending={p.pending} onClick={p.onOpen}>
      <Avatar face={p.face} size={36} />
      <span className="post-summary">
        <b className="clip" title={p.title}>
          {p.title}
        </b>
        <span className="post-line">
          {p.by && (
            <em className="clip" title={p.by}>
              {p.by}
            </em>
          )}
          <span className="clip" title={p.line}>
            {p.line}
          </span>
          {p.work && <Beads {...p.work} />}
        </span>
      </span>
      <span className="workers" title={p.working.map((w) => w.name).join(", ")}>
        {p.working.slice(0, 3).map((w) => (
          <Avatar key={w.name} face={w} size={24} />
        ))}
        {p.working.length > 3 && <small>+{p.working.length - 3}</small>}
      </span>
      <small className="clip" title={p.section}>
        {p.section}
      </small>
      <time className="clip" title={p.time}>
        {p.time}
      </time>
    </button>
  );
}
