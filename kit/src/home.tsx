import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";
import { type Tone } from "./link.tsx";
import { Slide } from "./slide.tsx";
import { Beads, type Stage } from "./work.tsx";

/** The home page's column: the writer, then the groups. */
export function Home(p: { writer: ReactNode; children: ReactNode }) {
  return (
    <Slide>
      {p.writer}
      {p.children}
    </Slide>
  );
}

/** Posts of one state, or with something new. `asking` wait for the boss, `done` is quieter. */
export function PostGroup(p: {
  title: string;
  count: number;
  tone: Tone | "news";
  children: ReactNode;
  more?: ReactNode;
}) {
  return (
    <section data-tone={p.tone}>
      <h3>
        {p.title} <small>{p.count}</small>
      </h3>
      {p.tone === "asking" ? <div className="waiting-posts">{p.children}</div> : p.children}
      {p.more}
    </section>
  );
}

/** One post in the list. `line` is its newest words, or its result when it is solved. */
export function PostRow(p: {
  /** Stays the same from the moment it is written, so that the row can be followed through the groups. */
  id: string;
  /** Its number in the project (`#12`); left out while pending. */
  n?: number;
  face: Face;
  title: string;
  by?: string;
  line: string;
  working: Face[];
  /** Its pieces of work; left out when it was not split. */
  work?: { stages: Stage[]; label: string };
  section?: string;
  time: string;
  tone: Tone;
  /** Something for the boss came since they last looked. */
  news?: boolean;
  /** How many comments are new, in words; left out when none is. */
  fresh?: string;
  /** Not at the core yet. */
  pending?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="post-row"
      data-id={p.id}
      data-tone={p.tone}
      data-pending={p.pending}
      data-news={p.news}
      onClick={p.onOpen}
    >
      <Avatar face={p.face} size={36} />
      <span className="post-summary">
        <span className="post-title">
          {p.n !== undefined && <span className="post-n">#{p.n}</span>}
          <b className="clip" title={p.title}>
            {p.title}
          </b>
          {p.fresh && <small>{p.fresh}</small>}
        </span>
        <span className="post-line">
          {p.by && (
            <em className="clip" title={p.by}>
              {p.by}
            </em>
          )}
          <span className="clip" title={p.line}>
            {p.line}
          </span>
        </span>
      </span>
      <span className="workers" title={p.working.map((w) => w.name).join(", ")}>
        {p.working.slice(0, 3).map((w) => (
          <Avatar key={w.name} face={w} size={24} />
        ))}
        {p.working.length > 3 && <small>+{p.working.length - 3}</small>}
      </span>
      {p.work && <Beads {...p.work} />}
      <small className="clip" title={p.section}>
        {p.section}
      </small>
      <time className="clip" title={p.time}>
        {p.time}
      </time>
    </button>
  );
}
