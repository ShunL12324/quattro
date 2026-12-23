import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";

/** The members page's column: `MemberRow` parts. */
export function Roster(p: { children: ReactNode }) {
  return <div data-roster>{p.children}</div>;
}

/** A standing member: who, what for, run by what, and the posts it works in right now. The row opens it. */
export function MemberRow(p: {
  face: Face;
  role: string;
  /** The engine and the model. */
  runs: string;
  /** Why it cannot work: what its engine lacks. */
  missing?: string;
  posts: { n: number; title: string; onOpen: () => void }[];
  openLabel: string;
  onOpen: () => void;
}) {
  return (
    <div className="member-row">
      <Avatar face={p.face} size={36} />
      <div className="member-who">
        <button type="button" title={p.openLabel} aria-label={p.openLabel} onClick={p.onOpen}>
          <b className="clip">{p.face.name}</b>
        </button>
        <span className="clip" title={p.role}>
          {p.role}
        </span>
      </div>
      <div className="member-runs">
        <span className="clip" title={p.runs}>
          {p.runs}
        </span>
        {p.missing && (
          <span className="clip" data-missing title={p.missing}>
            {p.missing}
          </span>
        )}
      </div>
      <div className="member-posts">
        {p.posts.map((post) => (
          <button key={post.n} type="button" title={`#${post.n} ${post.title}`} onClick={post.onOpen}>
            <small>#{post.n}</small>
            <span className="clip">{post.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
