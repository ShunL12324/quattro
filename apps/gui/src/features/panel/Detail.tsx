// A detail opened from a right-panel tab (a file, a diff, a document, the group overview) as a page of
// the panel: DetailPage with the tab's name as its label. Its tab keeps its list
// and its scroll behind it; closing it gives the focus back to the row last viewed.
import { type ReactNode } from "react";

import { DetailPage, type Step } from "./DetailPage";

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
  shows,
  children,
}: {
  /** What it is: the tab's name ("改动", "文件", "资料"). */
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
  /** Code, diffs and documents open wide; the overview at the panel's width. */
  wide?: boolean;
  /** Its place in the tab's list, for ← → and the pager. */
  step?: Step;
  /** The item shown (a path, a name): asking for another one brings the page to the front. */
  shows?: string | number;
  children: ReactNode;
}) {
  return (
    <DetailPage
      label={back}
      title={title}
      sub={sub}
      tools={tools}
      actions={actions}
      className={className}
      wide={wide}
      step={step}
      shows={shows}
      onClose={onBack}
    >
      {children}
    </DetailPage>
  );
}
