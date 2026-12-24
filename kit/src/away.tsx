import "./away.css";

import { type ReactNode } from "react";

import { type Stage } from "./work.tsx";

/**
 * What happened in a post while the boss was away: `AwayItem` parts. Folded, only its title is left.
 * `more`: there are others, and a way to see them.
 */
export function Away(p: {
  title: string;
  open: boolean;
  toggle: string;
  onToggle: () => void;
  more?: { label: string; onClick: () => void };
  children: ReactNode;
}) {
  return (
    <section className="away" data-open={p.open}>
      <button type="button" className="away-head" aria-expanded={p.open} onClick={p.onToggle}>
        <b className="clip">{p.title}</b>
        <small>{p.toggle}</small>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M6 3 11 8 6 13" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {p.open && <ul>{p.children}</ul>}
      {p.open && p.more && (
        <button type="button" className="away-more" onClick={p.more.onClick}>
          {p.more.label}
        </button>
      )}
    </section>
  );
}

/**
 * One thing that happened, or waits; a click goes to it. `who` did `what`; `line`: how it ended, or what is asked.
 * `files`: the names of those that changed; `more`: there are others, and a way to see them.
 * `extra`: inline controls below the summary (such as an `Ask`), outside the jump button.
 */
export function AwayItem(p: {
  stage: Stage;
  who?: string;
  what: string;
  line?: string;
  files?: readonly string[];
  more?: { label: string; onClick?: () => void };
  extra?: ReactNode;
  onOpen: () => void;
}) {
  return (
    <li className="away-item" data-stage={p.stage}>
      <i className="bead" aria-hidden="true" data-stage={p.stage} />
      <button type="button" onClick={p.onOpen}>
        <span>
          {p.who && <b>{p.who}</b>} {p.what}
        </span>
        {p.line && <span className="away-line">{p.line}</span>}
        {!!p.files?.length && (
          <span className="away-files">
            {p.files.map((file) => (
              <code key={file}>{file}</code>
            ))}
          </span>
        )}
      </button>
      {p.extra && <div className="away-extra">{p.extra}</div>}
      {p.more &&
        (p.more.onClick ? (
          <button type="button" className="away-more" onClick={p.more.onClick}>
            {p.more.label}
          </button>
        ) : (
          <small className="away-more">{p.more.label}</small>
        ))}
    </li>
  );
}
