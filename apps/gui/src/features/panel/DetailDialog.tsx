// A task's or a member's detail as a centred modal (#617): the kit dialog (title row with tools and
// close, a scrolling body), wide enough to read; Esc or the backdrop closes it and the focus goes back
// to the row it was opened from. Files, documents and diffs keep the main-area reader (Detail.tsx).
import { type ReactNode } from "react";

import { Dialog } from "../../ui/Dialog";

export function DetailDialog({
  label,
  back,
  tools,
  title,
  sub,
  actions,
  className = "",
  onClose,
  children,
}: {
  /** The title row's label (what the dialog shows: 任务, 成员资料). */
  label: string;
  /** A way back to the dialog this one replaced (a member opened from a task). */
  back?: ReactNode;
  tools?: ReactNode;
  /** The detail's own heading in the body (a task's title). */
  title?: ReactNode;
  sub?: ReactNode;
  /** The detail's actions, in a row under the body. */
  actions?: ReactNode;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog name="detail" title={label} lead={back} tools={tools} focusField={false} onClose={onClose}>
      <div className={`pdetail dialog-detail ${className}`}>
        {title && <h1 className="pdetail-title">{title}</h1>}
        {sub && <small className="pdetail-sub">{sub}</small>}
        <div className="pdetail-body">{children}</div>
        {actions && <div className="pdetail-actions">{actions}</div>}
      </div>
    </Dialog>
  );
}
