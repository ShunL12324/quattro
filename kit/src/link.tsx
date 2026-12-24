import { Icon } from "./controls.tsx";
export { Menu, MenuItem } from "./menu.tsx";

/** How a post stands, for its row, its link and its counter. */
export type Tone = "asking" | "doing" | "done";

/** Another post, by number and title: where this one came from, what was split off, what it was joined to. */
export function PostLink(p: { n: number; title: string; why?: string; tone: Tone; state: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="post-link"
      data-tone={p.tone}
      title={`#${p.n} ${p.title} · ${p.state}`}
      onClick={p.onOpen}
    >
      {p.why && <small className="clip">{p.why}</small>}
      <b>#{p.n}</b>
      <span className="clip">{p.title}</span>
      <small className="clip">{p.state}</small>
    </button>
  );
}

/** A line of the search's answers. `text`: the words around what was found; `by`: who said them. */
export function Hit(p: {
  n: number;
  title: string;
  by?: string;
  text: string;
  time: string;
  state?: string;
  tone: Tone;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="hit" data-tone={p.tone} onClick={p.onOpen}>
      <b className="clip" title={p.title}>
        <small>#{p.n}</small> {p.title}
      </b>
      <span className="clip" title={p.text}>
        {p.by && <em>{p.by}</em>}
        {p.text}
      </span>
      <span className="hit-meta">
        {p.state && (
          <small className="clip" title={p.state}>
            {p.state}
          </small>
        )}
        <time className="clip" title={p.time}>
          {p.time}
        </time>
      </span>
    </button>
  );
}

/** The search field in the bar of the home page. */
export function Search(p: { value: string; placeholder: string; onChange: (value: string) => void }) {
  return (
    <label className="search-box">
      <Icon name="search" />
      <input
        type="search"
        className="search"
        value={p.value}
        placeholder={p.placeholder}
        aria-label={p.placeholder}
        onChange={(e) => p.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229 && p.value) {
            e.preventDefault();
            p.onChange("");
          }
        }}
      />
    </label>
  );
}
