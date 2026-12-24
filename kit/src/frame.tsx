import { type ReactNode, useCallback, useRef, useState } from "react";

import { Icon, type IconName } from "./controls.tsx";
import { ContextMenuPanel, type MenuAnchor } from "./menu.tsx";

const glyphs = {
  minimize: "M2 6.5h8",
  maximize: "M2.5 2.5h7v7h-7Z",
  restore: "M1.5 4.5h6v6h-6ZM4.5 3V1.5h6v6H9",
  close: "m2.5 2.5 7 7m0-7-7 7",
};

export function WindowButton({
  kind,
  label,
  onClick,
}: {
  kind: "minimize" | "maximize" | "restore" | "close";
  label: string;
  onClick: () => void;
}) {
  return (
    <button type="button" data-window={kind} aria-label={label} title={label} onClick={onClick}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" fill="none">
        <path d={glyphs[kind]} />
      </svg>
    </button>
  );
}

/** The window: rail on the left, the page on the right. `windowButtons` is the shell's (none on a Mac). */
export function Frame(p: { rail: ReactNode; windowButtons?: ReactNode; notice?: ReactNode; children: ReactNode }) {
  return (
    <div data-frame>
      <nav>
        <div className="brand" data-tauri-drag-region />
        {p.rail}
      </nav>
      <div className="window-tools">{p.windowButtons}</div>
      <main>
        {p.notice && <p role="status">{p.notice}</p>}
        {p.children}
      </main>
    </div>
  );
}

export function RailGroup(p: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={p.title}>
      <header>
        <span className="clip" title={p.title}>
          {p.title}
        </span>
        {p.action}
      </header>
      {p.children}
    </section>
  );
}

/** A place in the rail: a project by its mark, or with `icon` a page of the app. */
/** `count`: posts that wait for the boss. While some do, `workingLabel` is left out, not to be read as one with it. */
export function RailRow(p: {
  label: string;
  /** Chooses the mark, whatever the label becomes. */
  seed?: number;
  icon?: IconName;
  selected?: boolean;
  count?: number;
  newResultLabel?: string;
  workingLabel?: string;
  menu?: ReactNode;
  menuLabel?: string;
  onClick: () => void;
}) {
  const rowRef = useRef<HTMLButtonElement>(null);
  const [menuAt, setMenuAt] = useState<MenuAnchor | null>(null);
  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenuAt(null);
    if (restoreFocus) rowRef.current?.focus({ preventScroll: true });
  }, []);

  // Keep the mark stable when the list reorders.
  let hash = 2166136261;
  for (const ch of p.label) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619);
  const mark = p.seed === undefined ? hash >>> 28 : p.seed % 16;
  return (
    <>
      <button
        ref={rowRef}
        className="rail-row"
        type="button"
        title={p.label}
        aria-current={p.selected ? "page" : undefined}
        data-menu-open={menuAt !== null ? "true" : undefined}
        onClick={p.onClick}
        onContextMenu={
          p.menu
            ? (e) => {
                e.preventDefault();
                const hasPoint = e.clientX !== 0 || e.clientY !== 0;
                setMenuAt(hasPoint ? { x: e.clientX, y: e.clientY } : "trigger");
              }
            : undefined
        }
        onKeyDown={
          p.menu
            ? (e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                  e.preventDefault();
                  setMenuAt("trigger");
                }
              }
            : undefined
        }
      >
        {p.icon ? (
          <span className="rail-icon">
            <Icon name={p.icon} />
          </span>
        ) : (
          <span className="mark" style={{ backgroundPositionX: -20 * mark }}>
            {p.newResultLabel && (
              <span className="rail-news" role="img" aria-label={p.newResultLabel} title={p.newResultLabel} />
            )}
          </span>
        )}
        <span className="clip">{p.label}</span>
        {p.workingLabel && !p.count && <span className="rail-working">{p.workingLabel}</span>}
        {!!p.count && <small>{p.count}</small>}
      </button>
      {p.menu && menuAt !== null && (
        <ContextMenuPanel anchor={menuAt} trigger={rowRef} label={p.menuLabel ?? p.label} onClose={closeMenu}>
          {p.menu}
        </ContextMenuPanel>
      )}
    </>
  );
}

/** A page: its bar, which drags the window, and what scrolls under it. `onBack` turns the title into the way back. */
export function Page(p: { title: string; onBack?: () => void; tools?: ReactNode; children: ReactNode }) {
  return (
    <>
      <header data-tauri-drag-region>
        {p.onBack ? (
          <button type="button" className="back" title={p.title} onClick={p.onBack}>
            <Icon name="back" />
            <span className="clip">{p.title}</span>
          </button>
        ) : (
          <h2 data-tauri-drag-region title={p.title} className="clip">
            {p.title}
          </h2>
        )}
        {p.tools && <div className="page-tools">{p.tools}</div>}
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
