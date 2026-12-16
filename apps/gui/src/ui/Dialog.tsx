// Modal dialogs on the native <dialog> element, drawn with design/'s sheet dialog (design/css/pages.css
// .sheet-dialog, js/pages/settings.js modal()): the title row, a scrolling .stack and the foot line.
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { reduced } from "../design/motion";
import { useScrollEdges } from "./scrollEdges";

/** A closing dialog fades out as a copy of its layer, left over the page for 90 ms (overlays.css
 *  .dialog-layer.leaving): it takes no input, and fields keep what was typed in them. */
function leaveLayer(dialog: HTMLDialogElement) {
  if (reduced() || !dialog.isConnected) return;
  const copy = document.createElement("div");
  copy.className = `${dialog.className} outgoing leaving`;
  copy.setAttribute("open", "");
  copy.setAttribute("aria-hidden", "true");
  for (const child of dialog.children) copy.append(child.cloneNode(true));
  const typed = dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  copy.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach((field, i) => {
    field.value = typed[i]?.value ?? "";
  });
  for (const node of copy.querySelectorAll("[id]")) node.removeAttribute("id");
  document.body.append(copy);
  const done = () => copy.remove();
  copy.addEventListener("animationend", done, { once: true });
  setTimeout(done, 1000);
}

export function DialogLayer({
  title,
  onClose,
  children,
  className = "",
  focusField = true,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Extra classes on the layer (a full-window overlay styles itself). */
  className?: string;
  /** Whether the first field takes the focus (a form); a detail to read leaves it on the dialog. */
  focusField?: boolean;
}) {
  const layer = useRef<HTMLDialogElement>(null);
  // read once, as the dialog opens
  const focusFirst = useRef(focusField);
  useLayoutEffect(() => {
    const dialog = layer.current!;
    dialog.showModal();
    if (focusFirst.current) dialog.querySelector<HTMLElement>(".sheet-dialog > .stack :is(input, textarea)")?.focus();
    return () => {
      leaveLayer(dialog);
      dialog.close();
    };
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
  lead,
  tools,
  onClose,
  children,
  foot,
  width,
  name,
  focusField,
}: {
  title: string;
  /** Optional leading icon/badge in the title row (e.g. Confirm's danger sign). */
  lead?: ReactNode;
  /** Small tools in the title row, before the close button (a detail's copy, more). */
  tools?: ReactNode;
  focusField?: boolean;
  onClose: () => void;
  children: ReactNode;
  foot?: ReactNode;
  width?: number;
  /** data-dialog, for styles that belong to one dialog (design/css/pages.css [data-dialog=…]) */
  name?: string;
}) {
  const { t } = useTranslation();
  const body = useRef<HTMLDivElement>(null);
  useScrollEdges(body);
  // the platform's scrollbar sits in the dialog padding, so fields stay aligned with the title
  useLayoutEffect(() => {
    const el = body.current;
    if (el) el.style.setProperty("--scroll-inset", (el.offsetWidth - el.clientWidth) / 2 + "px");
  });
  return (
    <DialogLayer title={title} onClose={onClose} focusField={focusField}>
      <div className="sheet-dialog" data-dialog={name} style={width ? { width } : undefined}>
        <div className="spread modal-title">
          {lead ? (
            <div className="line modal-title-lead">
              {lead}
              <h2 className="clip">{title}</h2>
            </div>
          ) : (
            <h2 className="clip">{title}</h2>
          )}
          <span className="line modal-title-tools">
            {tools}
            <button className="tool" aria-label={t("action.close")} title={t("action.close")} onClick={onClose}>
              <Icon name="close" size={18} />
            </button>
          </span>
        </div>
        <div className="stack" ref={body}>
          {children}
        </div>
        {/* the foot's actions sit at the right end (design/css/pages.css .form-foot) */}
        {foot && (
          <div className="line form-foot">
            <span className="fill" />
            {foot}
          </div>
        )}
      </div>
    </DialogLayer>
  );
}
