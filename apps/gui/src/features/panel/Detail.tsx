// Main-area detail frame (slice D1, #card-567): tasks, diffs, files and library documents mount
// <Detail> from their right-panel tab; Detail registers its breadcrumb header with reader.ts and
// portals its body into App's main-area `.reader` plane (beside chat at >=2100 px, covering it
// below). Esc closes the reader back to the conversation.
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { clearReaderEntry, setReaderEntry, useReaderState } from "./reader";

export function Detail({
  back,
  onBack,
  title,
  sub,
  tools,
  actions,
  className = "",
  wide = true,
  children,
}: {
  /** Breadcrumb section name, e.g. "任务", "改动", "文件", "资料". */
  back: string;
  onBack: () => void;
  title: ReactNode;
  sub?: ReactNode;
  /** Small tools shown at the right end of the reader breadcrumb bar. */
  tools?: ReactNode;
  /** The detail's actions, in a row under the body (open, versions, download). */
  actions?: ReactNode;
  /** A variant of the frame (the library's reader: `doc-reader`). */
  className?: string;
  /** Wide reader content (e.g. diffs at up to 1240 px). */
  wide?: boolean;
  /** Retained for caller compatibility; unused now that Detail opens in the main-area reader. */
  leavesBack?: () => boolean;
  children: ReactNode;
}) {
  const id = useId();
  const { host, entry } = useReaderState();
  const onBackRef = useRef(onBack);
  useLayoutEffect(() => {
    onBackRef.current = onBack;
  });

  // Register metadata while visible; React <Activity mode="hidden"> runs cleanup automatically.
  useLayoutEffect(() => {
    setReaderEntry({
      id,
      back,
      onBack: () => onBackRef.current(),
      tools,
      wide,
      className,
    });
  }, [id, back, tools, wide, className]);

  useEffect(() => () => clearReaderEntry(id), [id]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) onBackRef.current();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);

  if (!host || entry?.id !== id) return null;

  return createPortal(
    <div className={`pdetail reader-detail ${className}`}>
      <h1 className="pdetail-title">{title}</h1>
      {sub && <small className="pdetail-sub">{sub}</small>}
      <div className="pdetail-body">{children}</div>
      {actions && <div className="pdetail-actions">{actions}</div>}
    </div>,
    host,
  );
}
