// A detail as a page of the side panel (#card-1095): a task, a member, a file, a diff, a document, the project
// overview. It lies over the panel, so the conversation stays in view and in use; code and diffs get a wider
// page, which reaches over the conversation's edge while it is open. Back and Esc close it; ← → (or the pager)
// step to the previous or next item of the list it came from. The panel under it keeps its tab and its scroll,
// and the focus goes back to the row last viewed.
// With the new look every page takes the place of the chat instead (features/panel/newlook.css).
// Pages can lie on each other (a task opened from the chat over a file): the newest shows, Back uncovers the next.
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { useNewLook } from "../../lib/prefs";
import { CHAT_HOST, HOST, pushLayer } from "../../ui/dialogLayers";
import { useScrollEdges } from "../../ui/scrollEdges";
import { tip } from "../../ui/tooltip";
import { closePage, leave, openPage } from "./pages";

/** Where the item stands in its list, and the way to its neighbours (absent at either end). */
export interface Step {
  at: number;
  of: number;
  prev?: () => void;
  next?: () => void;
}

export function DetailPage({
  label,
  tools,
  title,
  sub,
  actions,
  className = "",
  wide = false,
  step,
  shows,
  onClose,
  children,
}: {
  /** What the page is (the tab's name, "Member profile"), for a screen reader. */
  label: string;
  tools?: ReactNode;
  /** The detail's own heading in the body (a task's title, a file's name). */
  title?: ReactNode;
  sub?: ReactNode;
  /** The detail's actions, in a row under the body. */
  actions?: ReactNode;
  className?: string;
  /** Code and diffs: the wide page; otherwise the panel's own width. */
  wide?: boolean;
  step?: Step;
  /** The item shown: when another one is asked for, the page comes to the front. */
  shows?: string | number;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const newLook = useNewLook();
  const page = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const closing = useRef(onClose);
  useScrollEdges(body);
  useLayoutEffect(() => {
    closing.current = onClose;
  });
  // (runs again when its tab or thread shows again: Activity pauses effects while it is hidden, but a
  // portal stays where it is, so the page hides itself)
  useLayoutEffect(() => {
    const el = page.current!;
    const before = document.activeElement as HTMLElement | null;
    const entry = {
      el,
      close: () => {
        // a setting saves as it is left (ui/Field.tsx); a page that goes away would not tell it
        const at = document.activeElement;
        if (at instanceof HTMLElement && "saves" in at.dataset && el.contains(at)) at.blur();
        leave(el);
        closing.current();
      },
    };
    el.hidden = false;
    const take = openPage(entry);
    const drop = pushLayer({ ...entry, page: true });
    if (!el.contains(before)) el.focus({ preventScroll: true });
    return () => {
      drop();
      const inside = el.contains(document.activeElement) || document.activeElement === document.body;
      el.hidden = true;
      const under = take();
      if (!inside) return;
      // the list's current row is the last item viewed (other threads' panels are there too, not drawn)
      const row = [
        ...document.querySelectorAll<HTMLElement>('.side-dock [aria-current="true"], .side-dock [aria-current="page"]'),
      ].find((el) => el.getClientRects().length > 0);
      const back = under ?? row ?? before;
      requestAnimationFrame(() => back?.isConnected && back.focus({ preventScroll: true }));
    };
  }, [shows]);
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [shows]);
  // ← → step, unless a field or something nearer took the key
  useEffect(() => {
    if (!step) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const go = e.key === "ArrowLeft" ? step.prev : e.key === "ArrowRight" ? step.next : undefined;
      // (the conversation beside it has its own use for the keys)
      if (!go || !page.current?.contains(e.target as Node)) return;
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, .media-frame, [contenteditable]:not([contenteditable=false])")) return;
      e.preventDefault();
      go();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [step]);
  return createPortal(
    <section
      ref={page}
      className={`detail-page ${wide ? "is-wide" : ""}`}
      data-page={wide ? "wide" : "detail"}
      tabIndex={-1}
      aria-label={label}
    >
      <header className="page-head" data-tauri-drag-region>
        <button type="button" className="btn ghost mini" onClick={() => closePage(page.current)}>
          <Icon name="back" size={14} />
          {t("action.back")}
        </button>
        <span className="fill" data-tauri-drag-region />
        {tools && <span className="line page-tools">{tools}</span>}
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
      </header>
      <div ref={body} className="page-body">
        <div className={`pdetail ${className}`}>
          {title && <h1 className="pdetail-title">{title}</h1>}
          {sub && <small className="pdetail-sub">{sub}</small>}
          <div className="pdetail-body">{children}</div>
          {actions && <div className="pdetail-actions">{actions}</div>}
        </div>
      </div>
    </section>,
    document.querySelector(newLook ? CHAT_HOST : HOST) ?? document.querySelector(HOST) ?? document.body,
  );
}
