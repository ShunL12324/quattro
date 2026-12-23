import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { Tool } from "./controls.tsx";

/** Outside the scrolling tree, so folding or clipping a branch cannot clip the image. */
export function ImageView(p: { src: string; alt: string; closeLabel: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  return createPortal(
    <dialog
      ref={dialog}
      className="image-view"
      aria-label={p.alt}
      onCancel={(e) => {
        e.preventDefault();
        p.onClose();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) p.onClose();
      }}
    >
      <Tool icon="close" label={p.closeLabel} onClick={p.onClose} />
      <img src={p.src} alt={p.alt} />
    </dialog>,
    document.body,
  );
}
