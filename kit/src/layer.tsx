import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const behind = "[data-frame] > :is(nav, main)";
/** What had the focus before the first layer; one that takes another's place keeps it. */
let back: Element | null = null;
let openLayers = 0;

/**
 * Something over the page, one at a time: the page behind is out of reach, but the window's own buttons and its bar
 * are not, which a modal `<dialog>` would shut off too. Escape is `onClose`; the focus goes in, and back afterwards.
 */
export function Layer(p: {
  className: string;
  label?: string;
  labelledBy?: string;
  onClose: () => void;
  /** Also closes on a click beside what is in it. */
  dismiss?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(p.onClose);
  // Before a field in the layer takes the focus.
  const [from] = useState(() => document.activeElement);

  useEffect(() => {
    close.current = p.onClose;
  });

  useLayoutEffect(() => {
    openLayers += 1;
    if (!from?.closest(".layer")) back = from;
    const page = document.querySelectorAll<HTMLElement>(behind);
    for (const el of page) el.inert = true;
    const layer = ref.current!;
    if (!layer.contains(document.activeElement))
      layer.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      close.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      for (const el of page) el.inert = false;
      openLayers -= 1;
      if (back instanceof HTMLElement && back.isConnected) back.focus();
      if (openLayers === 0) {
        const prev = back;
        queueMicrotask(() => {
          if (openLayers === 0 && back === prev) back = null;
        });
      }
    };
  }, [from]);

  return createPortal(
    <div className="layer" ref={ref} onClick={(e) => e.stopPropagation()}>
      <div className="layer-bar" data-tauri-drag-region />
      <div
        className={p.className}
        role="dialog"
        aria-modal="true"
        aria-label={p.label}
        aria-labelledby={p.labelledBy}
        onClick={(e) => {
          if (p.dismiss && e.target === e.currentTarget) p.onClose();
        }}
      >
        {p.children}
      </div>
    </div>,
    document.body,
  );
}
