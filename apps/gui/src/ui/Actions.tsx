// Actions menu (design/css/controls.css .action-pop, .is-submenu): one trigger (`Actions`) or a
// point-anchored menu (`ContextMenu`) that gathers an area's secondary actions, with optional
// cascading submenus (e.g. reassigning a task).
// Letter keys work while a menu is open; arrows, Home, End and Enter move and choose; ArrowRight
// opens a submenu, ArrowLeft or Esc closes only the submenu before closing the root menu; Tab
// closes and returns focus to the trigger. Shift+F10 on the trigger opens it. Destructive items
// still confirm through ui/Confirm.
import { Fragment, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { reduced } from "../design/motion";

export interface Action {
  id: string;
  label: string;
  icon?: string;
  /** Optional custom leading element (e.g. an Avatar in a reassign submenu). */
  leading?: ReactNode;
  /** A single letter or key legend (e.g. "F2"), shown as the item's keycap. */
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

/** A closing menu fades out as a copy left where it was (overlays.css .action-pop.leaving), while the
 *  menu itself goes at once; inside a modal the copy stays in that modal's layer. */
function leaveMenu(pop: HTMLElement) {
  if (reduced() || !pop.isConnected) return;
  const box = pop.getBoundingClientRect();
  const copy = pop.cloneNode(true) as HTMLElement;
  for (const attr of ["popover", "id", "role", "aria-label"]) copy.removeAttribute(attr);
  for (const node of copy.querySelectorAll("[id]")) node.removeAttribute("id");
  copy.setAttribute("aria-hidden", "true");
  copy.classList.add("leaving");
  copy.style.setProperty("--leave-opacity", getComputedStyle(pop).opacity);
  copy.style.left = `${box.left}px`;
  copy.style.top = `${box.top}px`;
  (pop.closest("dialog[open]") ?? document.body).append(copy);
  const done = () => copy.remove();
  copy.addEventListener("animationend", done, { once: true });
  setTimeout(done, 1000);
}
export function Actions({
  label,
  items,
  compact = false,
  bar = false,
  icon = "more",
  triggerRef: externalRef,
}: {
  label: string;
  items: Action[];
  compact?: boolean;
  /** The size of a title bar's buttons. */
  bar?: boolean;
  icon?: string;
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const internalRef = useRef<HTMLButtonElement>(null);
  const trigger = externalRef ?? internalRef;

  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) trigger.current?.focus({ preventScroll: true });
  };

  const triggerProps = {
    ref: trigger,
    type: "button" as const,
    "aria-label": label,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "aria-keyshortcuts": "Shift+F10",
    title: label,
    onClick: () => setOpen((was) => !was),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.shiftKey && e.key === "F10") {
        e.preventDefault();
        setOpen(true);
      }
    },
  };

  return (
    <>
      {bar ? (
        <button className="ib" {...triggerProps}>
          <Icon name={icon} size={18} />
        </button>
      ) : compact ? (
        <button className="tool mini" {...triggerProps}>
          <Icon name={icon} size={15} />
        </button>
      ) : (
        <button className="btn mini ghost" {...triggerProps}>
          <Icon name={icon} size={14} />
          {t("action.actions")}
        </button>
      )}
      {open && <ActionMenuPop label={label} items={items} triggerRef={trigger} onClose={close} />}
    </>
  );
}

/** Point-anchored action menu (e.g. right-click context menu) sharing the same popover & submenu engine. */
export function ContextMenu({
  label,
  items,
  pos,
  onClose,
}: {
  label: string;
  items: Action[];
  pos: { x: number; y: number };
  /** Called when the menu closes; `refocus` is true on keyboard dismiss/selection and false on blur. */
  onClose: (refocus: boolean) => void;
}) {
  return <ActionMenuPop label={label} items={items} pos={pos} onClose={onClose} />;
}

function renderLeading(a: Action) {
  if (a.leading) return a.leading;
  if (a.icon) return <Icon name={a.icon} size={16} />;
  return <span aria-hidden="true" />;
}

function renderTrailing(a: Action) {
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
}

function ActionMenuPop({
  label,
  items,
  triggerRef,
  pos,
  onClose,
}: {
  label: string;
  items: Action[];
  triggerRef?: RefObject<HTMLButtonElement | null>;
  pos?: { x: number; y: number };
  onClose: (refocus: boolean) => void;
}) {
  const [subId, setSubId] = useState<string | null>(null);
  const subFocusFirst = useRef(false);
  const menu = useRef<HTMLDivElement>(null);
  const subMenu = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  const activeParent = subId ? items.find((a) => a.id === subId && a.children?.length && !a.disabled) : undefined;
  const subOpen = !!activeParent;

  const closeAll = (refocus: boolean) => {
    setSubId(null);
    onCloseRef.current(refocus);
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
    closeAll(true);
    a.onSelect?.();
  };

  const posX = pos?.x;
  const posY = pos?.y;

  // Position and open the root menu popover.
  // Depend only on primitive anchor coordinates so parent re-renders with fresh callbacks or
  // `items` arrays never re-run cleanup and hide the open menu under the user.
  useLayoutEffect(() => {
    const pop = menu.current;
    if (!pop) return;
    const box = triggerRef?.current;
    if (posX === undefined && !box) return;
    pop.showPopover();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    if (posX !== undefined && posY !== undefined) {
      pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, posX)) + "px";
      pop.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, posY)) + "px";
      pop.toggleAttribute("data-above", posY > pop.offsetTop + h / 2);
    } else if (box) {
      const r = box.getBoundingClientRect();
      const panel = box.closest(".panel")?.getBoundingClientRect();
      const x =
        box.closest(".folder-actions")?.getBoundingClientRect().left ??
        Math.max(panel ? panel.left + 8 : 8, r.right - w);
      const y = r.bottom + h + 12 <= window.innerHeight ? r.bottom + 4 : r.top - h - 4;
      pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x)) + "px";
      pop.style.top = Math.max(8, y) + "px";
      pop.toggleAttribute("data-above", y < r.top);
    }
    pop.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
    const dismiss = () => {
      setSubId(null);
      onCloseRef.current(false);
    };
    window.addEventListener("resize", dismiss);
    const scroll = (e: Event) => {
      const target = e.target as Node;
      if (menu.current?.contains(target) || subMenu.current?.contains(target)) return;
      if (!box || target.contains?.(box)) dismiss();
    };
    document.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("resize", dismiss);
      document.removeEventListener("scroll", scroll, true);
      if (pop.matches(":popover-open")) {
        leaveMenu(pop);
        pop.hidePopover();
      }
    };
  }, [posX, posY, triggerRef]);

  // Position and open the cascading submenu popover next to its parent item.
  // Depend only on primitive [subOpen, subId] so parent re-renders with fresh `items` arrays
  // never re-run cleanup and hide the open submenu under the user's keyboard.
  useLayoutEffect(() => {
    const sub = subMenu.current;
    const parentBtn = subId ? itemRefs.current.get(subId) : null;
    if (!subOpen || !sub || !parentBtn) return;
    sub.showPopover();
    const pr = parentBtn.getBoundingClientRect();
    const mr = menu.current?.getBoundingClientRect() ?? pr;
    const w = sub.offsetWidth;
    const h = sub.offsetHeight;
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
    const originY = Math.max(8, Math.min(h - 8, pr.top + pr.height / 2 - top));
    sub.style.setProperty("--sub-origin", `${originY}px`);
    if (subFocusFirst.current) {
      subFocusFirst.current = false;
      sub.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
    }
    return () => {
      if (sub.matches(":popover-open")) sub.hidePopover();
    };
  }, [subOpen, subId]);

  const handleMenuBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (!next || (!menu.current?.contains(next) && !subMenu.current?.contains(next) && next !== triggerRef?.current)) {
      closeAll(false);
    }
  };

  return (
    <>
      <div
        ref={menu}
        className="menu action-pop"
        popover="manual"
        role="menu"
        aria-label={label}
        onContextMenu={(e) => e.preventDefault()}
        onBlur={handleMenuBlur}
        onKeyDown={(e) => {
          const rows = [...(menu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? [])];
          const at = rows.indexOf(document.activeElement as HTMLButtonElement);
          if (e.key === "Tab" || e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            closeAll(true);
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
      {subOpen && activeParent?.children?.length && (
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
              closeAll(true);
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
