import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";

/** The post page's two columns: the post with its tree, and what is beside it. */
export function PostLayout(p: { side: ReactNode; children: ReactNode }) {
  return (
    <div data-post>
      <article>{p.children}</article>
      <aside>{p.side}</aside>
    </div>
  );
}

/** What the boss wrote. `result`: the one line it was solved with. */
export function PostHead(p: { title: string; meta: string; result?: string; children: ReactNode }) {
  return (
    <header>
      <h1>{p.title}</h1>
      {p.children}
      <small>{p.meta}</small>
      {p.result && <p data-result>{p.result}</p>}
    </header>
  );
}

/** Text from Markdown: the app renders the elements, this gives them their type. */
export function Prose({ children }: { children: ReactNode }) {
  return <div data-prose>{children}</div>;
}

/** A name in a text. `you` is the boss. */
export function Mention({ name, you }: { name: string; you?: boolean }) {
  return <span data-you={you}>@{name}</span>;
}

/** The replies to the post: `Said` parts. */
export function Tree({ children }: { children: ReactNode }) {
  return <ul>{children}</ul>;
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
  children: ReactNode;
  replies?: ReactNode;
}) {
  return (
    <li>
      <article id={p.id} data-lit={p.lit} data-pending={p.pending}>
        <Avatar face={p.face} size={28} />
        <b>{p.face.name}</b> <small>{p.tag}</small> <time>{p.time}</time>
        {p.children}
        {p.now && <p>{p.now}</p>}
        {p.failed && (
          <p role="alert">
            {p.failed.why}
            <button type="button" onClick={p.failed.onRetry}>
              {p.failed.retryLabel}
            </button>
          </p>
        )}
        {p.reply && (
          <button type="button" onClick={p.reply.onClick}>
            {p.reply.label}
          </button>
        )}
      </article>
      {p.replies && <ul>{p.replies}</ul>}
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

/** Somebody in this post and what they are doing. */
export function Person(p: { face: Face; tag?: string; doing: string }) {
  return (
    <div>
      <Avatar face={p.face} size={40} />
      <b>{p.face.name}</b> <small>{p.tag}</small>
      <span>{p.doing}</span>
    </div>
  );
}
