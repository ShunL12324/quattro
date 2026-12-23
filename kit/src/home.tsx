import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";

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
  section?: string;
  time: string;
  tone: "doing" | "done";
  /** Not at the core yet. */
  pending?: boolean;
  onOpen: () => void;
}) {
  return (
    <button type="button" data-tone={p.tone} data-pending={p.pending} onClick={p.onOpen}>
      <Avatar face={p.face} size={36} />
      <b>{p.title}</b>
      <span>
        {p.by && <em>{p.by}</em>} {p.line}
      </span>
      {p.working.map((w) => (
        <Avatar key={w.name} face={w} size={24} />
      ))}
      <small>{p.section}</small>
      <time>{p.time}</time>
    </button>
  );
}
