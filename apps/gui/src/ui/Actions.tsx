// Actions menu (design/css/controls.css .action-pop, .is-submenu): one trigger (`Actions`) or a
// point-anchored menu (`ContextMenu`) that gathers an area's secondary actions, with optional
// cascading submenus (e.g. reassigning a task).
// Letter keys work while a menu is open; arrows, Home, End and Enter move and choose; ArrowRight
// opens a submenu, ArrowLeft or Esc closes only the submenu before closing the root menu; Tab
// closes and returns focus to the trigger. Shift+F10 on the trigger opens it. Destructive items
// still confirm through ui/Confirm.
import {
  type FocusEvent,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { leaveMenu } from "./leaveMenu";
import { tip } from "./tooltip";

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
    "aria-label": label,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "aria-keyshortcuts": "Shift+F10",
    ...tip(label),
    onClick: () => setOpen((was) => !was),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.shiftKey && e.key === "F10") {
        e.preventDefault();
        setOpen(true);
      }
    },
  };

  return (
    <>
      {bar ? (
        <button type="button" className="ib" {...triggerProps}>
          <Icon name={icon} size={18} />
        </button>
      ) : compact ? (
        <button type="button" className="tool mini" {...triggerProps}>
          <Icon name={icon} size={15} />
        </button>
      ) : (
        <button type="button" className="btn mini ghost" {...triggerProps}>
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
        {a.meta && <span className="menu-note">{a.meta}</span>}
        <span className="menu-check" aria-hidden="true">
          <Icon name="check" size={15} />
        </span>
      </span>
    );
  }
  if (a.key) {
    return (
      <kbd aria-hidden="true" className="kbd">
        {a.key}
      </kbd>
    );
  }
  if (a.meta) {
    return (
      <span className="menu-meta">
        <span className="menu-note">{a.meta}</span>
      </span>
    );
  }
  return <span aria-hidden="true" />;
}

function placeRootMenu(
  pop: HTMLDivElement,
  posX: number | undefined,
  posY: number | undefined,
  box: HTMLButtonElement | null,
) {
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  if (posX !== undefined && posY !== undefined) {
    pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, posX)) + "px";
    pop.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, posY)) + "px";
    pop.toggleAttribute("data-above", posY > pop.offsetTop + h / 2);
    return;
  }
  if (!box) return;
  const r = box.getBoundingClientRect();
  const panel = box.closest(".panel")?.getBoundingClientRect();
  const x =
    box.closest(".folder-actions")?.getBoundingClientRect().left ?? Math.max(panel ? panel.left + 8 : 8, r.right - w);
  const y = r.bottom + h + 12 <= window.innerHeight ? r.bottom + 4 : r.top - h - 4;
  pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x)) + "px";
  pop.style.top = Math.max(8, y) + "px";
  pop.toggleAttribute("data-above", y < r.top);
}

function placeSubMenu(sub: HTMLDivElement, parentBtn: HTMLButtonElement, rootMenu: HTMLDivElement | null) {
  const pr = parentBtn.getBoundingClientRect();
  const mr = rootMenu?.getBoundingClientRect() ?? pr;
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
}

function enabledMenuRows(container: HTMLDivElement | null): HTMLButtonElement[] {
  return [...(container?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? [])];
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
  const [subRef] = useState(() => (el: HTMLDivElement | null) => {
    subMenu.current = el;
    return () => {
      if (el) leaveMenu(el);
      subMenu.current = null;
    };
  });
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

  useRootPopover({
    menuRef: menu,
    subMenuRef: subMenu,
    triggerRef,
    posX: pos?.x,
    posY: pos?.y,
    onDismiss: () => closeAll(false),
  });
  useSubPopover({ subOpen, subId, subMenuRef: subMenu, menuRef: menu, itemRefs, subFocusFirstRef: subFocusFirst });

  const onMenuBlur = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (!next || (!menu.current?.contains(next) && !subMenu.current?.contains(next) && next !== triggerRef?.current)) {
      closeAll(false);
    }
  };

  return (
    <>
      {/* eslint-disable-next-line jsx-a11y-x/interactive-supports-focus -- WAI-ARIA menu container handles keydown bubbling from focused role="menuitem" buttons */}
      <div
        ref={menu}
        className="menu action-pop"
        popover="manual"
        role="menu"
        aria-label={label}
        onContextMenu={(e) => e.preventDefault()}
        onBlur={onMenuBlur}
        onKeyDown={(e) =>
          onRootMenuKeyDown({
            e,
            menuEl: menu.current,
            items,
            openSub,
            run,
            closeAll,
            clearSub: () => setSubId(null),
          })
        }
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
      {subOpen && activeParent?.children && activeParent.children.length > 0 && (
        <ActionSubMenu
          key={subId}
          subRef={subRef}
          subMenu={subMenu}
          parentLabel={activeParent.label}
          childrenItems={activeParent.children}
          onBlur={onMenuBlur}
          onRun={run}
          onCloseSub={() => closeSub(true)}
          onCloseAll={() => closeAll(true)}
        />
      )}
    </>
  );
}

function onRootMenuKeyDown({
  e,
  menuEl,
  items,
  openSub,
  run,
  closeAll,
  clearSub,
}: {
  e: KeyboardEvent;
  menuEl: HTMLDivElement | null;
  items: Action[];
  openSub: (id: string, focusFirst: boolean) => void;
  run: (a: Action, viaKeyboard?: boolean) => void;
  closeAll: (refocus: boolean) => void;
  clearSub: () => void;
}) {
  const rows = enabledMenuRows(menuEl);
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "Tab" || e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeAll(true);
    return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
  const currentItem = items.find((a) => a.id === rows[at]?.dataset.actionId);
  if (e.key === "ArrowRight" && currentItem?.children?.length && !currentItem.disabled) {
    e.preventDefault();
    openSub(currentItem.id, true);
    return;
  }
  const byKey = items.find((a) => !a.disabled && a.key && a.key.toUpperCase() === e.key.toUpperCase());
  if (byKey) run(byKey, true);
  else if (e.key === "Home") {
    clearSub();
    rows[0]?.focus();
  } else if (e.key === "End") {
    clearSub();
    rows[rows.length - 1]?.focus();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    clearSub();
    rows[(at + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]?.focus();
  } else return;
  e.preventDefault();
}

/** Position and open the root menu popover. Depend only on primitive anchor coordinates so parent
 *  re-renders with fresh callbacks or `items` arrays never re-run cleanup and hide the open menu. */
function useRootPopover({
  menuRef,
  subMenuRef,
  triggerRef,
  posX,
  posY,
  onDismiss,
}: {
  menuRef: RefObject<HTMLDivElement | null>;
  subMenuRef: RefObject<HTMLDivElement | null>;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  posX?: number;
  posY?: number;
  onDismiss: () => void;
}) {
  const dismissRef = useRef(onDismiss);
  useLayoutEffect(() => {
    dismissRef.current = onDismiss;
  });

  useLayoutEffect(() => {
    const pop = menuRef.current;
    if (!pop) return;
    const box = triggerRef?.current ?? null;
    if (posX === undefined && !box) return;
    pop.showPopover();
    placeRootMenu(pop, posX, posY, box);
    pop.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
    const dismiss = () => dismissRef.current();
    window.addEventListener("resize", dismiss);
    const scroll = (e: Event) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || subMenuRef.current?.contains(target)) return;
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
  }, [menuRef, subMenuRef, posX, posY, triggerRef]);
}

/** Position and open the cascading submenu popover next to its parent item. Depend only on
 *  primitive [subOpen, subId] so parent re-renders never hide the open submenu under the user. */
function useSubPopover({
  subOpen,
  subId,
  subMenuRef,
  menuRef,
  itemRefs,
  subFocusFirstRef,
}: {
  subOpen: boolean;
  subId: string | null;
  subMenuRef: RefObject<HTMLDivElement | null>;
  menuRef: RefObject<HTMLDivElement | null>;
  itemRefs: RefObject<Map<string, HTMLButtonElement>>;
  subFocusFirstRef: RefObject<boolean>;
}) {
  useLayoutEffect(() => {
    const sub = subMenuRef.current;
    const parentBtn = subId ? itemRefs.current.get(subId) : null;
    if (!subOpen || !sub || !parentBtn) return;
    sub.showPopover();
    placeSubMenu(sub, parentBtn, menuRef.current);
    if (subFocusFirstRef.current) {
      subFocusFirstRef.current = false;
      sub.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
    }
    return () => {
      if (sub.matches(":popover-open")) sub.hidePopover();
    };
  }, [subOpen, subId, subMenuRef, menuRef, itemRefs, subFocusFirstRef]);
}

function ActionSubMenu({
  subRef,
  subMenu,
  parentLabel,
  childrenItems,
  onBlur,
  onRun,
  onCloseSub,
  onCloseAll,
}: {
  subRef: (el: HTMLDivElement | null) => () => void;
  subMenu: RefObject<HTMLDivElement | null>;
  parentLabel: string;
  childrenItems: Action[];
  onBlur: (e: FocusEvent) => void;
  onRun: (a: Action, viaKeyboard?: boolean) => void;
  onCloseSub: () => void;
  onCloseAll: () => void;
}) {
  const onKeyDown = (e: KeyboardEvent) => {
    const rows = enabledMenuRows(subMenu.current);
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Tab") {
      e.preventDefault();
      onCloseAll();
      return;
    }
    if (e.key === "Escape" || e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      onCloseSub();
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
    const byKey = childrenItems.find((c) => !c.disabled && c.key && c.key.toUpperCase() === e.key.toUpperCase());
    if (byKey) onRun(byKey, true);
    else if (e.key === "Home") rows[0]?.focus();
    else if (e.key === "End") rows[rows.length - 1]?.focus();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      rows[(at + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]?.focus();
    } else return;
    e.preventDefault();
  };

  return (
    // eslint-disable-next-line jsx-a11y-x/interactive-supports-focus -- WAI-ARIA submenu container handles keydown bubbling from focused role="menuitem" buttons
    <div
      ref={subRef}
      className="menu action-pop is-submenu"
      popover="manual"
      role="menu"
      aria-label={parentLabel}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    >
      {childrenItems.map((c) => (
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
            onClick={() => onRun(c, false)}
          >
            {renderLeading(c)}
            <span className="nm">{c.label}</span>
            {renderTrailing(c)}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
