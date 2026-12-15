// Actions menu (design/css/controls.css .action-pop, .is-submenu): one trigger that gathers an
// area's secondary actions, with optional cascading submenus (e.g. reassigning a task).
// Letter keys work while a menu is open; arrows, Home, End and Enter move and choose; ArrowRight
// opens a submenu, ArrowLeft or Esc closes only the submenu before closing the root menu; Tab
// closes and returns focus to the trigger. Shift+F10 on the trigger opens it. Destructive items
// still confirm through ui/Confirm.
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";

export interface Action {
  id: string;
  label: string;
  icon?: string;
  /** Optional custom leading element (e.g. an Avatar in a reassign submenu). */
  leading?: ReactNode;
  /** A single letter, shown as the item's keycap. */
  key?: string;
  /** Optional trailing metadata text (e.g. role or status). */
  meta?: string;
  /** Marks the currently chosen option (shows a check mark). */
  selected?: boolean;
  onSelect?: () => void;
  /** Nested submenu items; renders a chevron and opens a cascading submenu. */
  children?: Action[];
  /** Renders a hairline divider before this item. */
  separatorBefore?: boolean;
  destructive?: boolean;
  disabled?: boolean;
}

function safeShowPopover(el: HTMLElement | null) {
  if (el && typeof el.showPopover === "function") {
    try {
      el.showPopover();
    } catch {
      // already open
    }
  }
}

function safeHidePopover(el: HTMLElement | null) {
  if (el && typeof el.hidePopover === "function") {
    try {
      if (el.matches(":popover-open")) el.hidePopover();
    } catch {
      // already closed or unsupported in test env
    }
  }
}

export function Actions({ label, items, compact = false }: { label: string; items: Action[]; compact?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [subId, setSubId] = useState<string | null>(null);
  const subFocusFirst = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const subMenu = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const activeParent = subId ? items.find((a) => a.id === subId && a.children?.length && !a.disabled) : undefined;

  const closeAll = (refocus = true) => {
    setSubId(null);
    setOpen(false);
    if (refocus) trigger.current?.focus({ preventScroll: true });
  };

  const closeSub = (refocusParent = true) => {
    const parentId = subId;
    setSubId(null);
    if (refocusParent && parentId) itemRefs.current.get(parentId)?.focus({ preventScroll: true });
  };

  const openSub = (id: string, focusFirst: boolean) => {
    subFocusFirst.current = focusFirst;
    setSubId(id);
  };

  const run = (a: Action, viaKeyboard = false) => {
    if (a.disabled) return;
    if (a.children?.length) {
      openSub(a.id, viaKeyboard);
      return;
    }
    closeAll();
    a.onSelect?.();
  };

  // Close when clicking outside root menu, submenu and trigger.
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menu.current?.contains(target) && !subMenu.current?.contains(target) && !trigger.current?.contains(target)) {
        closeAll(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  // Position and open the root menu popover.
  useLayoutEffect(() => {
    const pop = menu.current;
    const box = trigger.current;
    if (!open || !pop || !box) return;
    safeShowPopover(pop);
    const r = box.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const panel = box.closest(".panel")?.getBoundingClientRect();
    const x = Math.max(panel ? panel.left + 8 : 8, r.right - w);
    const y = r.bottom + h + 12 <= window.innerHeight ? r.bottom + 4 : r.top - h - 4;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x)) + "px";
    pop.style.top = Math.max(8, y) + "px";
    pop.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
    const dismiss = () => {
      setSubId(null);
      setOpen(false);
    };
    window.addEventListener("resize", dismiss);
    const scroll = (e: Event) => (e.target as Node).contains?.(box) && dismiss();
    document.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("resize", dismiss);
      document.removeEventListener("scroll", scroll, true);
      safeHidePopover(pop);
    };
  }, [open]);

  // Position and open the cascading submenu popover next to its parent item.
  useLayoutEffect(() => {
    const sub = subMenu.current;
    const parentBtn = subId ? itemRefs.current.get(subId) : null;
    if (!open || !activeParent || !sub || !parentBtn) return;
    safeShowPopover(sub);
    const pr = parentBtn.getBoundingClientRect();
    const mr = menu.current?.getBoundingClientRect() ?? pr;
    const w = sub.offsetWidth || 196;
    const h = sub.offsetHeight || 160;
    const gap = 8;
    const fitsRight = mr.right + gap + w <= window.innerWidth - 8;
    const reverse = !fitsRight && mr.left - gap - w >= 8;
    sub.classList.toggle("reverse", reverse);
    const left = reverse
      ? Math.max(8, mr.left - gap - w)
      : Math.max(8, Math.min(window.innerWidth - w - 8, mr.right + gap));
    const top = Math.max(8, Math.min(window.innerHeight - h - 8, pr.top - 4));
    sub.style.left = left + "px";
    sub.style.top = top + "px";
    // Anchor the diagonal pointer bridge at the parent row's vertical centre.
    const originY = Math.max(8, Math.min(h - 8, pr.top + pr.height / 2 - top));
    sub.style.setProperty("--sub-origin", `${originY}px`);
    if (subFocusFirst.current) {
      subFocusFirst.current = false;
      sub.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
    }
    return () => {
      safeHidePopover(sub);
    };
  }, [open, subId, activeParent]);

  const handleMenuBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (!next || (!menu.current?.contains(next) && !subMenu.current?.contains(next) && next !== trigger.current)) {
      setSubId(null);
      setOpen(false);
    }
  };

  const triggerProps = {
    ref: trigger,
    type: "button" as const,
    "aria-label": label,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "aria-keyshortcuts": "Shift+F10",
    title: label,
    onClick: () => {
      if (open) {
        setSubId(null);
        setOpen(false);
      } else {
        setOpen(true);
      }
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.shiftKey && e.key === "F10") {
        e.preventDefault();
        setOpen(true);
      }
    },
  };

  const renderLeading = (a: Action) => {
    if (a.leading) return a.leading;
    if (a.icon) return <Icon name={a.icon} size={16} />;
    return <span aria-hidden="true" />;
  };

  const renderTrailing = (a: Action) => {
    if (a.children?.length) {
      return (
        <span className="menu-sub-chev" aria-hidden="true">
          <Icon name="chevron-right" size={14} />
        </span>
      );
    }
    if (a.selected) {
      return (
        <span className="menu-meta">
          {a.meta && <span>{a.meta}</span>}
          <span className="menu-check" aria-hidden="true">
            <Icon name="check" size={15} />
          </span>
        </span>
      );
    }
    if (a.key) {
      return (
        <kbd aria-hidden="true" className="kbd">
          {a.key.toUpperCase()}
        </kbd>
      );
    }
    if (a.meta) return <span className="menu-meta">{a.meta}</span>;
    return <span aria-hidden="true" />;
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
          onBlur={handleMenuBlur}
          onKeyDown={(e) => {
            const rows = [
              ...(menu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? []),
            ];
            const at = rows.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === "Tab" || e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeAll();
              return;
            }
            if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
            const currentId = rows[at]?.dataset.actionId;
            const currentItem = items.find((a) => a.id === currentId);
            if (e.key === "ArrowRight" && currentItem?.children?.length && !currentItem.disabled) {
              e.preventDefault();
              openSub(currentItem.id, true);
              return;
            }
            const byKey = items.find((a) => !a.disabled && a.key && a.key.toUpperCase() === e.key.toUpperCase());
            if (byKey) run(byKey, true);
            else if (e.key === "Home") {
              setSubId(null);
              rows[0]?.focus();
            } else if (e.key === "End") {
              setSubId(null);
              rows[rows.length - 1]?.focus();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              setSubId(null);
              rows[(at + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]?.focus();
            } else return;
            e.preventDefault();
          }}
        >
          {items.map((a) => {
            const hasSub = !!a.children?.length;
            return (
              <Fragment key={a.id}>
                {a.separatorBefore && <hr className="menu-sep" />}
                <button
                  ref={(node) => {
                    if (node) itemRefs.current.set(a.id, node);
                    else itemRefs.current.delete(a.id);
                  }}
                  type="button"
                  role="menuitem"
                  data-action-id={a.id}
                  tabIndex={-1}
                  disabled={a.disabled}
                  aria-haspopup={hasSub ? "menu" : undefined}
                  aria-expanded={hasSub ? subId === a.id : undefined}
                  aria-keyshortcuts={a.key ? a.key.toUpperCase() : undefined}
                  className={`menu-item ${a.destructive ? "destructive" : ""}`}
                  onPointerEnter={() => {
                    if (hasSub && !a.disabled) openSub(a.id, false);
                    else if (subId !== null) setSubId(null);
                  }}
                  onClick={() => run(a, false)}
                >
                  {renderLeading(a)}
                  <span className="nm">{a.label}</span>
                  {renderTrailing(a)}
                </button>
              </Fragment>
            );
          })}
        </div>
      )}
      {open && activeParent?.children?.length && (
        <div
          ref={subMenu}
          className="menu action-pop is-submenu"
          popover="manual"
          role="menu"
          aria-label={activeParent.label}
          onBlur={handleMenuBlur}
          onKeyDown={(e) => {
            const rows = [
              ...(subMenu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? []),
            ];
            const at = rows.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === "Tab") {
              e.preventDefault();
              closeAll();
              return;
            }
            if (e.key === "Escape" || e.key === "ArrowLeft") {
              e.preventDefault();
              e.stopPropagation();
              closeSub(true);
              return;
            }
            if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
            const byKey = activeParent.children?.find(
              (c) => !c.disabled && c.key && c.key.toUpperCase() === e.key.toUpperCase(),
            );
            if (byKey) run(byKey, true);
            else if (e.key === "Home") rows[0]?.focus();
            else if (e.key === "End") rows[rows.length - 1]?.focus();
            else if (e.key === "ArrowDown" || e.key === "ArrowUp")
              rows[(at + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]?.focus();
            else return;
            e.preventDefault();
          }}
        >
          {activeParent.children.map((c) => (
            <Fragment key={c.id}>
              {c.separatorBefore && <hr className="menu-sep" />}
              <button
                type="button"
                role="menuitem"
                data-action-id={c.id}
                tabIndex={-1}
                disabled={c.disabled}
                aria-keyshortcuts={c.key ? c.key.toUpperCase() : undefined}
                aria-current={c.selected ? "true" : undefined}
                className={`menu-item ${c.destructive ? "destructive" : ""}`}
                onClick={() => run(c, false)}
              >
                {renderLeading(c)}
                <span className="nm">{c.label}</span>
                {renderTrailing(c)}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </>
  );
}
