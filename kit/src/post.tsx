import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";
import { Button } from "./controls.tsx";

/** The post page's two columns: the post with its tree, and what is beside it. */
export function PostLayout(p: { side: ReactNode; children: ReactNode }) {
  return (
    <div data-post>
      <article>{p.children}</article>
      <aside>
        <div>{p.side}</div>
      </aside>
    </div>
  );
}

/** What the boss wrote. `id`: for a jump to it. Without `title` while the text itself is all there is to call it by. `result`: the one line it was solved with. `newer`: a `PostLink` to the post that changed it. */
export function PostHead(p: {
  title?: string;
  meta: string;
  result?: string;
  newer?: ReactNode;
  id?: string;
  children: ReactNode;
}) {
  return (
    <header id={p.id}>
      {p.title && <h1>{p.title}</h1>}
      {p.children}
      <small>{p.meta}</small>
      {p.result && <p data-result>{p.result}</p>}
      {p.newer}
    </header>
  );
}

/** Text from Markdown: the app renders the elements, this gives them their type. */
export function Prose({ children }: { children: ReactNode }) {
  return <div data-prose>{children}</div>;
}

/** A name in a text. `you` is the boss. */
export function Mention({ name, you }: { name: string; you?: boolean }) {
  return <span data-you={!!you}>@{name}</span>;
}

/** The replies to the post: `Said` parts. */
export function Tree({ children }: { children: ReactNode }) {
  return <ul className="tree">{children}</ul>;
}

/**
 * One comment and, inside it, its replies. The silver wire from the comment above is drawn by the part.
 * `id` goes on the element, so an address can jump to it; `lit` marks where a jump landed, for a moment.
 */
export function Said(p: {
  id: string;
  face: Face;
  tag?: string;
  time: string;
  now?: string;
  lit?: boolean;
  /** Sent, not at the core yet; or refused, with why and a way to send it again. */
  pending?: boolean;
  failed?: { why: string; retryLabel: string; onRetry: () => void };
  reply?: { label: string; onClick: () => void };
  /** The other thing to do with a comment: make it a post of its own. */
  split?: { label: string; onClick: () => void };
  /** Came since the boss last looked. */
  fresh?: boolean;
  /** Below the text: an `Ask`, `PostLink` parts. */
  extra?: ReactNode;
  children: ReactNode;
  replies?: ReactNode;
}) {
  return (
    <li className="said">
      <article id={p.id} data-lit={p.lit} data-pending={p.pending} data-now={!!p.now} data-fresh={p.fresh}>
        <Avatar face={p.face} size={28} />
        <div>
          <header>
            <b className="clip" title={p.face.name}>
              {p.face.name}
            </b>
            {p.tag && (
              <small className="clip" title={p.tag}>
                {p.tag}
              </small>
            )}
            <time className="clip" title={p.time}>
              {p.time}
            </time>
            {(p.split || p.reply) && (
              <span className="comment-actions">
                {p.split && <Button onClick={p.split.onClick}>{p.split.label}</Button>}
                {p.reply && <Button onClick={p.reply.onClick}>{p.reply.label}</Button>}
              </span>
            )}
          </header>
          {p.children}
          {p.extra}
          {p.now && (
            <footer className="clip" title={p.now}>
              {p.now}
            </footer>
          )}
          {p.failed && (
            <p role="alert">
              {p.failed.why}
              <Button onClick={p.failed.onRetry}>{p.failed.retryLabel}</Button>
            </p>
          )}
        </div>
      </article>
      {p.replies && <ul className="replies">{p.replies}</ul>}
    </li>
  );
}

export function SideSection(p: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4>{p.title}</h4>
      {p.children}
    </section>
  );
}

/** How much of the whole somebody used: `amount` in words, `share` from 0 to 1. `title`: what it is made of. */
export function Usage(p: { name: string; amount: string; share: number; title: string }) {
  return (
    <div className="usage" title={p.title}>
      <span className="clip">{p.name}</span>
      <span>{p.amount}</span>
      <meter aria-label={p.name} min={0} max={1} value={p.share} />
    </div>
  );
}

/** The sum above `Usage` parts. `title`: what it leaves out. */
export function UsageTotal(p: { amount: string; title?: string }) {
  return (
    <p className="usage-total" title={p.title}>
      {p.amount}
    </p>
  );
}

/** Somebody in this post and what they are doing. `work`: the piece of work they are on right now. */
export function Person(p: { face: Face; tag?: string; work?: string; doing: string; more?: ReactNode }) {
  return (
    <div className="person" data-state={p.face.light}>
      <Avatar face={p.face} size={40} />
      <div>
        <div>
          <b className="clip" title={p.face.name}>
            {p.face.name}
          </b>
          {p.tag && (
            <small className="clip" title={p.tag}>
              {p.tag}
            </small>
          )}
        </div>
        {p.work && (
          <span className="person-work clip" title={p.work}>
            {p.work}
          </span>
        )}
        {/* (what somebody at work is doing changes all the time: one line, so that nothing moves) */}
        <span className={p.face.light === "work" ? "clip" : undefined} title={p.doing}>
          {p.doing}
        </span>
        {p.more}
      </div>
    </div>
  );
}
