// What is open from a list, beside it in the same window: its name and one line about it, its tools, then the thing
// itself, which alone scrolls. ← → go to the one before and after it in the list.
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { topDialog } from "./dialogLayers";
import { useScrollEdges } from "./scrollEdges";
import { tip } from "./tooltip";

/** Where the open one stands in its list, and the way to the ones beside it. */
export interface Step {
  at: number;
  of: number;
  prev?: () => void;
  next?: () => void;
}

/** Where ← → belong to what has the focus. */
const KEEPS_ARROWS =
  "input, textarea, select, .media-frame, [role=menu], [contenteditable]:not([contenteditable=false])";

export function Reader({
  title,
  sub,
  tools,
  className = "",
  step,
  shows,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  tools?: ReactNode;
  className?: string;
  step?: Step;
  /** What is shown: another one starts at its top. */
  shows: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const steps = useRef(step);
  useLayoutEffect(() => {
    steps.current = step;
  });
  useScrollEdges(body);
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [shows]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const go = e.key === "ArrowLeft" ? steps.current?.prev : e.key === "ArrowRight" ? steps.current?.next : undefined;
      if (!go || (e.target instanceof Element && e.target.closest(KEEPS_ARROWS))) return;
      // (not while a dialog lies over the window it is in)
      if (!topDialog()?.el.contains(root.current)) return;
      e.preventDefault();
      go();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <section ref={root} className={`reader ${className}`}>
      <header className="reader-head">
        <div className="reader-name">
          <h3 className="reader-title">{title}</h3>
          {!!sub && <small className="reader-sub">{sub}</small>}
        </div>
        <span className="line reader-tools">
          {step && step.of > 1 && (
            <span className="line detail-pager">
              <button
                type="button"
                className="tool mini"
                aria-label={t("action.previous")}
                {...tip(t("action.previous"))}
                disabled={!step.prev}
                onClick={step.prev}
              >
                <span className="detail-pager-back">
                  <Icon name="chevron-right" size={15} />
                </span>
              </button>
              <span className="detail-pager-at">{t("action.position", { at: step.at, of: step.of })}</span>
              <button
                type="button"
                className="tool mini"
                aria-label={t("action.next")}
                {...tip(t("action.next"))}
                disabled={!step.next}
                onClick={step.next}
              >
                <Icon name="chevron-right" size={15} />
              </button>
            </span>
          )}
          {tools}
        </span>
      </header>
      <div ref={body} className="reader-body">
        {children}
      </div>
    </section>
  );
}
