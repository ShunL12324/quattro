// A detail as a centred modal (#617, #630): a task, a member, a file, a diff, a document, the group
// overview. The kit dialog: a title row with tools, a pager and close, then a scrolling body. Code and
// diffs open wide, the rest at reading width. ×, Esc or a click outside closes it; ← → (or the pager)
// step to the previous or next item of the list it came from. Closing gives the focus to that list's
// current row (the last item viewed), so the chat and the panel are where they were.
import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { Dialog } from "../../ui/Dialog";
import { tip } from "../../ui/tooltip";

/** Where the item stands in its list, and the way to its neighbours (absent at either end). */
export interface Step {
  at: number;
  of: number;
  prev?: () => void;
  next?: () => void;
}

export function DetailDialog({
  label,
  back,
  tools,
  title,
  sub,
  actions,
  className = "",
  wide = false,
  step,
  onClose,
  children,
}: {
  /** The title row's label (what the dialog shows: 任务, 成员资料, 文件, 改动, 资料). */
  label: string;
  /** A way back to the dialog this one replaced (a member opened from a task). */
  back?: ReactNode;
  tools?: ReactNode;
  /** The detail's own heading in the body (a task's title, a file's name). */
  title?: ReactNode;
  sub?: ReactNode;
  /** The detail's actions, in a row under the body. */
  actions?: ReactNode;
  className?: string;
  /** Code and diffs: the wide dialog; otherwise reading width. */
  wide?: boolean;
  step?: Step;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // ← → step, unless a field or something nearer took the key
  useEffect(() => {
    if (!step) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const go = e.key === "ArrowLeft" ? step.prev : e.key === "ArrowRight" ? step.next : undefined;
      if (!go) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, .media-frame, [contenteditable]:not([contenteditable=false])")) return;
      e.preventDefault();
      go();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [step]);
  const close = () => {
    // the list's current row is the last item viewed: it takes the focus back once the dialog is gone
    const row = document.querySelector<HTMLElement>(
      '.side-dock [aria-current="true"], .side-dock [aria-current="page"]',
    );
    onClose();
    if (row) requestAnimationFrame(() => row.isConnected && row.focus({ preventScroll: true }));
  };
  const pager = step && step.of > 1 && (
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
  );
  return (
    <Dialog
      name={wide ? "detail-wide" : "detail"}
      title={label}
      lead={back}
      tools={
        (tools || pager) && (
          <>
            {tools}
            {pager}
          </>
        )
      }
      focusField={false}
      onClose={close}
    >
      <div className={`pdetail dialog-detail ${className}`}>
        {title && <h1 className="pdetail-title">{title}</h1>}
        {sub && <small className="pdetail-sub">{sub}</small>}
        <div className="pdetail-body">{children}</div>
        {actions && <div className="pdetail-actions">{actions}</div>}
      </div>
    </Dialog>
  );
}
