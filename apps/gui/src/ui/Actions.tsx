// Actions menu (design/js/kit.js actions(), interactions.js): one trigger that gathers an area's
// secondary actions. Each item has a letter key that works while the menu is open; arrows, Home,
// End and Enter move and choose; Esc or Tab closes and returns focus to the trigger. Shift+F10 on
// the trigger opens it. Destructive items still confirm through ui/Confirm.
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";

export interface Action {
  id: string;
  label: string;
  icon: string;
  /** a single letter, shown as the item's keycap */
  key: string;
  onSelect: () => void;
  destructive?: boolean;
  disabled?: boolean;
}

export function Actions({ label, items, compact = false }: { label: string; items: Action[]; compact?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const run = (a: Action) => {
    if (a.disabled) return;
    close();
    a.onSelect();
  };

  useLayoutEffect(() => {
    const pop = menu.current;
    const box = trigger.current;
    if (!open || !pop || !box) return;
    pop.showPopover();
    const r = box.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const panel = box.closest(".panel")?.getBoundingClientRect();
    const x = Math.max(panel ? panel.left + 8 : 8, r.right - w);
    const y = r.bottom + h + 12 <= window.innerHeight ? r.bottom + 4 : r.top - h - 4;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x)) + "px";
    pop.style.top = Math.max(8, y) + "px";
    pop.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
    const dismiss = () => setOpen(false);
    window.addEventListener("resize", dismiss);
    const scroll = (e: Event) => (e.target as Node).contains?.(box) && dismiss();
    document.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("resize", dismiss);
      document.removeEventListener("scroll", scroll, true);
      if (pop.matches(":popover-open")) pop.hidePopover();
    };
  }, [open]);

  const triggerProps = {
    ref: trigger,
    type: "button" as const,
    "aria-label": label,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "aria-keyshortcuts": "Shift+F10",
    title: label,
    onClick: () => setOpen(!open),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.shiftKey && e.key === "F10") {
        e.preventDefault();
        setOpen(true);
      }
    },
  };
  return (
    <>
      {compact ? (
        <button className="tool mini" {...triggerProps}>
          <Icon name="more" size={15} />
        </button>
      ) : (
        <button className="btn mini ghost" {...triggerProps}>
          <Icon name="more" size={14} />
          {t("action.actions")}
        </button>
      )}
      {open && (
        <div
          ref={menu}
          className="menu action-pop"
          popover="manual"
          role="menu"
          aria-label={label}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            if (!next || (!menu.current?.contains(next) && next !== trigger.current)) setOpen(false);
          }}
          onKeyDown={(e) => {
            const rows = [
              ...(menu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? []),
            ];
            const at = rows.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === "Tab" || e.key === "Escape") {
              e.preventDefault();
              close();
              return;
            }
            if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
            const byKey = items.find((a) => !a.disabled && a.key.toUpperCase() === e.key.toUpperCase());
            if (byKey) run(byKey);
            else if (e.key === "Home") rows[0]?.focus();
            else if (e.key === "End") rows[rows.length - 1]?.focus();
            else if (e.key === "ArrowDown" || e.key === "ArrowUp")
              rows[(at + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]?.focus();
            else return;
            e.preventDefault();
          }}
        >
          {items.map((a) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={a.disabled}
              aria-keyshortcuts={a.key.toUpperCase()}
              className={`menu-item ${a.destructive ? "destructive" : ""}`}
              onClick={() => run(a)}
            >
              <Icon name={a.icon} size={16} />
              <span className="nm">{a.label}</span>
              <kbd aria-hidden="true" className="kbd">
                {a.key.toUpperCase()}
              </kbd>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
