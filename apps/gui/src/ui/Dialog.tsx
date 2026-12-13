// Modal dialogs on the native <dialog> element, shaped like design/'s sheet dialog (design/css/pages.css
// .shade, .sheet-dialog): a veil, a lifted sheet, its title, a scrolling body and an optional foot.
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
export function DialogLayer({
  title,
  onClose,
  children,
  className = "",
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Extra classes on the layer (a full-window overlay styles itself). */
  className?: string;
}) {
  const layer = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = layer.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>(".dialog-body input, .dialog-body textarea")?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={layer}
      aria-label={title}
      className={`dialog-layer${className ? ` ${className}` : ""}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        // Ctrl/⌘ Enter runs the dialog's primary action (ui/Form DialogFoot), as its keycap says
        if (!(e.ctrlKey || e.metaKey) || e.key !== "Enter" || e.nativeEvent.isComposing) return;
        const submit = layer.current?.querySelector<HTMLButtonElement>("[data-submit]:not(:disabled)");
        if (!submit) return;
        e.preventDefault();
        submit.click();
      }}
    >
      {children}
    </dialog>
  );
}

export function Dialog({
  title,
  onClose,
  children,
  foot,
  width,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  foot?: ReactNode;
  width?: number;
}) {
  const { t } = useTranslation();
  return (
    <DialogLayer title={title} onClose={onClose}>
      <div className="dialog" style={width ? { width } : undefined}>
        <div className="dialog-head">
          <h4>{title}</h4>
          <button className="tool" aria-label={t("action.close")} onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {foot && <div className="dialog-foot">{foot}</div>}
      </div>
    </DialogLayer>
  );
}
