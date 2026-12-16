// A detail opened from a right-panel tab (a file, a diff, a document, the group overview) as a centred
// modal (#630, vega's option A): DetailDialog with the tab's name as its label. Its tab keeps its list
// and its scroll behind it; closing it gives the focus back to the row last viewed.
import { type ReactNode } from "react";

import { DetailDialog, type Step } from "./DetailDialog";

export function Detail({
  back,
  onBack,
  title,
  sub,
  tools,
  actions,
  className = "",
  wide = true,
  step,
  children,
}: {
  /** What it is, in the title row: the tab's name ("改动", "文件", "资料"). */
  back: string;
  /** Closes it. */
  onBack: () => void;
  title: ReactNode;
  sub?: ReactNode;
  /** Small tools in the title row (copy, edit, more). */
  tools?: ReactNode;
  /** The detail's actions, in a row under the body (open, versions, download). */
  actions?: ReactNode;
  /** A variant of the frame (the library's reader: `doc-reader`). */
  className?: string;
  /** Code and diffs open wide; a document or the overview at reading width. */
  wide?: boolean;
  /** Its place in the tab's list, for ← → and the pager. */
  step?: Step;
  children: ReactNode;
}) {
  return (
    <DetailDialog
      label={back}
      title={title}
      sub={sub}
      tools={tools}
      actions={actions}
      className={className}
      wide={wide}
      step={step}
      onClose={onBack}
    >
      {children}
    </DetailDialog>
  );
}
