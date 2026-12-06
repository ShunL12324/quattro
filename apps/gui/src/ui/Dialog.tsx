// Modal dialogs on the native <dialog> element.
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
export function DialogLayer({
  title,
  onClose,
  children,
  palette = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  palette?: boolean;
}) {
  const layer = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = layer.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>(".dialog-body input, .dialog-body textarea, .palette input")?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={layer}
      aria-label={title}
      className={`dialog-layer${palette ? " palette-layer" : ""}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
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
  width = 480,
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
      <div className="dialog pop-in" style={{ width }}>
        <div className="dialog-head">
          <h4>{title}</h4>
          <button className="icon-btn" aria-label={t("action.close")} onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {foot && <div className="dialog-foot">{foot}</div>}
      </div>
    </DialogLayer>
  );
}
