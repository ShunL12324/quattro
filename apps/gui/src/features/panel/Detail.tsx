// A detail inside a side-panel tab (a diff, a file, a library document), design/'s `.detail`: a way
// back with optional tools beside it, a title, a quiet line under it, the body, then its actions.
// It arrives from the side it was opened toward; while it is open the panel is wider; Esc goes back.
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

import { Icon } from "../../design";
import { arrive } from "../../design/motion";
import { actions as store } from "../../lib/store";

export function Detail({
  back,
  onBack,
  title,
  sub,
  tools,
  actions,
  className = "",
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
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    store.setPanelWide(true);
    backRef.current?.focus({ preventScroll: true });
    return () => store.setPanelWide(false);
  }, []);
  useLayoutEffect(() => {
    arrive(root.current, 20, 0);
  }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) onBack();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onBack]);
  return (
    <div className={`pdetail ${className}`} ref={root}>
      <div className="pdetail-bar">
        <button ref={backRef} type="button" className="btn mini ghost pdetail-back" onClick={onBack}>
          <Icon name="reply" size={14} />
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
