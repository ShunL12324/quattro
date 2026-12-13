// A detail inside a side-panel tab (a diff, a file, a library document), design/'s `.detail`: a way
// back with optional tools beside it, a title, a quiet line under it, the body, then its actions.
// It arrives from the side it was opened toward; Esc goes back. A wide detail (a diff, a file, a
// document) widens the panel while open; a task's detail opens in the panel's own width, so the
// conversation does not move, and is pushed in from the right and back out to it (detail.css).
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

import { Icon } from "../../design";
import { arrive, leaveCopy } from "../../design/motion";
import { actions as store } from "../../lib/store";

export function Detail({
  back,
  onBack,
  title,
  sub,
  tools,
  actions,
  className = "",
  wide = true,
  leavesBack,
  children,
}: {
  /** Where going back returns to, e.g. "改动". */
  back: string;
  onBack: () => void;
  title: ReactNode;
  sub?: ReactNode;
  /** Small tools beside the way back (copy, more). */
  tools?: ReactNode;
  /** The detail's actions, in a row under the body (open, versions, download). */
  actions?: ReactNode;
  /** A variant of the frame (the library's reader: `doc-reader`). */
  className?: string;
  /** Whether the panel widens while it is open (a task's detail does not). */
  wide?: boolean;
  /** An in-place detail: whether its unmount is going back to its list (then it slides out right). */
  leavesBack?: () => boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (wide) store.setPanelWide(true);
    backRef.current?.focus({ preventScroll: true });
    return () => {
      if (wide) store.setPanelWide(false);
    };
  }, [wide]);
  // a wide detail arrives from the side; one in place is pushed in by CSS (.push-in) and, when it
  // goes back to its list, leaves as a copy (its own DOM is still attached in this cleanup)
  const goingBack = useRef(leavesBack);
  useLayoutEffect(() => {
    goingBack.current = leavesBack;
  });
  useLayoutEffect(() => {
    const el = root.current;
    if (wide) arrive(el, 20, 0);
    return () => {
      if (!wide && goingBack.current?.()) leaveCopy(el, el?.closest<HTMLElement>(".panel-tab"), "push-back-out");
    };
  }, [wide]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) onBack();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onBack]);
  return (
    <div className={`pdetail ${wide ? "" : "push-in"} ${className}`} ref={root}>
      <div className="pdetail-bar">
        {/* in place it reads "← 任务"; a wide detail goes back with the reply arrow */}
        <button
          ref={backRef}
          type="button"
          className={`btn mini ghost pdetail-back ${wide ? "" : "back-arrow"}`}
          onClick={onBack}
        >
          <Icon name={wide ? "reply" : "arrow-right"} size={14} />
          {back}
        </button>
        <span className="fill" />
        {tools}
      </div>
      <h2 className="pdetail-title">{title}</h2>
      {sub && <small className="pdetail-sub">{sub}</small>}
      <div className="pdetail-body">{children}</div>
      {actions && <div className="pdetail-actions">{actions}</div>}
    </div>
  );
}
