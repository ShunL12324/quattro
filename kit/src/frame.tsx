import { type ReactNode } from "react";

/** The window: rail on the left, the page on the right. `windowButtons` is the shell's (none on a Mac). */
export function Frame(p: { rail: ReactNode; windowButtons?: ReactNode; notice?: ReactNode; children: ReactNode }) {
  return (
    <div data-frame>
      <nav>{p.rail}</nav>
      {p.windowButtons}
      {p.notice && <p role="status">{p.notice}</p>}
      <main>{p.children}</main>
    </div>
  );
}

export function RailGroup(p: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={p.title}>
      <header>
        {p.title}
        {p.action}
      </header>
      {p.children}
    </section>
  );
}

export function RailRow(p: { label: string; selected?: boolean; count?: number; onClick: () => void }) {
  return (
    <button type="button" aria-current={p.selected ? "page" : undefined} onClick={p.onClick}>
      {p.label}
      {!!p.count && <small>{p.count}</small>}
    </button>
  );
}

/** A page: its bar, which drags the window, and what scrolls under it. `onBack` turns the title into the way back. */
export function Page(p: { title: string; onBack?: () => void; tools?: ReactNode; children: ReactNode }) {
  return (
    <>
      <header data-tauri-drag-region>
        {p.onBack ? (
          <button type="button" onClick={p.onBack}>
            {p.title}
          </button>
        ) : (
          <h2>{p.title}</h2>
        )}
        {p.tools}
      </header>
      <div data-scroll>{p.children}</div>
    </>
  );
}

/** Nothing here yet: one sentence and what to do about it. */
export function Empty(p: { children: ReactNode; action?: ReactNode }) {
  return (
    <div data-empty>
      <p>{p.children}</p>
      {p.action}
    </div>
  );
}
