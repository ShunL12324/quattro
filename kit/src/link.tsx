import { type ReactNode } from "react";

/** How a post stands, for its row, its link and its counter. */
export type Tone = "asking" | "doing" | "done";

/** Another post, by number and title: where this one came from, what was split off, what it was joined to. */
export function PostLink(p: { n: number; title: string; why?: string; tone: Tone; state: string; onOpen: () => void }) {
  return (
    <button type="button" className="post-link" data-tone={p.tone} title={`#${p.n} ${p.title}`} onClick={p.onOpen}>
      {p.why && <small>{p.why}</small>}
      <b>#{p.n}</b>
      <span className="clip">{p.title}</span>
      <small>{p.state}</small>
    </button>
  );
}

/** A line of the search's answers. `text`: the words around what was found. */
export function Hit(p: { n: number; title: string; text: string; time: string; tone: Tone; onOpen: () => void }) {
  return (
    <button type="button" className="hit" data-tone={p.tone} onClick={p.onOpen}>
      <b className="clip">
        <small>#{p.n}</small> {p.title}
      </b>
      <span className="clip">{p.text}</span>
      <time>{p.time}</time>
    </button>
  );
}

/** The search field in the bar of the home page. */
export function Search(p: { value: string; placeholder: string; onChange: (value: string) => void }) {
  return (
    <input
      type="search"
      className="search"
      value={p.value}
      placeholder={p.placeholder}
      aria-label={p.placeholder}
      onChange={(e) => p.onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) p.onChange("");
      }}
    />
  );
}

/** A button that opens a short list of things to do. `children`: `MenuItem` parts. */
export function Menu(p: { label: string; children: ReactNode }) {
  return (
    <details className="menu">
      <summary aria-label={p.label} title={p.label}>
        ···
      </summary>
      <div role="menu">{p.children}</div>
    </details>
  );
}

export function MenuItem(p: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" onClick={p.onClick}>
      {p.children}
    </button>
  );
}
