import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

const items = "button:not([disabled]), input:not([disabled])";

/** The menu can grow a search field and results without closing or moving off screen. */
export function Menu(p: { label: string; children: ReactNode; onClose?: () => void }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [start, show] = useState<"first" | "last" | null>(null);
  const { onClose } = p;
  const close = useCallback(
    (restoreFocus: boolean) => {
      show(null);
      if (restoreFocus) trigger.current?.focus({ preventScroll: true });
      onClose?.();
    },
    [onClose],
  );

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el || !start) return;
    // Enter the top layer before measuring the panel against the viewport.
    el.showPopover?.();
    const place = () => {
      const box = trigger.current!.getBoundingClientRect();
      // Older WebKit can measure fixed offsets from a containing ancestor.
      let x = 0;
      let y = 0;
      if (typeof el.showPopover !== "function") {
        el.style.left = el.style.top = "0px";
        const origin = el.getBoundingClientRect();
        x = origin.left;
        y = origin.top;
      }
      const edge = 8;
      const below = window.innerHeight - box.bottom;
      const above = box.top;
      const up = below < el.scrollHeight + edge * 2 && above > below;
      el.style.maxHeight = Math.max(0, (up ? above : below) - edge * 2) + "px";
      el.style.top = (up ? box.top - edge - el.offsetHeight : box.bottom + edge) - y + "px";
      el.style.left = Math.max(edge, Math.min(box.right, window.innerWidth - edge) - el.offsetWidth) - x + "px";
    };
    place();
    const entries = el.querySelectorAll<HTMLElement>(items);
    (start === "last" ? entries[entries.length - 1] : entries[0])?.focus();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      el.hidePopover?.();
    };
  }, [start]);

  useEffect(() => {
    if (!start) return;
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) close(false);
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [start, close]);

  return (
    <div className="menu" ref={root}>
      <button
        type="button"
        ref={trigger}
        aria-haspopup="menu"
        aria-controls={start ? id : undefined}
        aria-expanded={!!start}
        aria-label={p.label}
        title={p.label}
        onClick={() => (start ? close(true) : show("first"))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            show(e.key === "ArrowDown" ? "first" : "last");
          }
        }}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
          {[3, 9, 15].map((x) => (
            <circle key={x} cx={x} cy="9" r="1.4" />
          ))}
        </svg>
      </button>
      {start && (
        <div
          className="menu-panel"
          popover="manual"
          id={id}
          role="menu"
          aria-label={p.label}
          ref={panel}
          onClick={(e) => {
            const button = (e.target as Element).closest("button");
            if (!button) return;
            if (button.dataset.keep) {
              requestAnimationFrame(() => panel.current?.querySelector<HTMLInputElement>("input")?.focus());
            } else close(true);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape" || e.key === "Tab") {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
              }
              close(true);
              return;
            }
            if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
            if (e.target instanceof HTMLInputElement && (e.key === "Home" || e.key === "End")) return;
            const list = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(items));
            const i = list.indexOf(e.target as HTMLElement);
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? list.length - 1
                  : (i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
            e.preventDefault();
            list[next]?.focus();
          }}
        >
          {p.children}
        </div>
      )}
    </div>
  );
}

/** Leave the menu up for an action that reveals more controls, such as choosing a post to join. */
export function MenuItem(p: { children: ReactNode; onClick: () => void; keepOpen?: boolean }) {
  return (
    <button type="button" role="menuitem" tabIndex={-1} data-keep={p.keepOpen || undefined} onClick={p.onClick}>
      {p.children}
    </button>
  );
}
