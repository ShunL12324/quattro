// Select (design/js/choices.js): a combobox trigger and a listbox in the top layer. aria-selected is
// the committed value only; the keyboard/pointer highlight is separate (.active and
// aria-activedescendant), and the value changes on Enter or click, never by moving the highlight.
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { leavesAsCopy } from "./leaveMenu";
import { tip } from "./tooltip";

export interface SelectItem {
  id: string;
  label: string;
  desc?: string;
  /** a short tag beside the label ("默认"); shown on the trigger too when the item is chosen */
  tag?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

/** Rows drawn as the list opens; more as one comes near their end (a project can have a thousand tasks). */
const ROWS = 60;

export function Select({
  items,
  value,
  onChange,
  label,
  title,
  placeholder,
  foot,
  empty,
  disabled,
}: {
  items: SelectItem[];
  value: string | null;
  onChange: (id: string) => void;
  /** the accessible name of the trigger and its list */
  label?: string;
  title?: string;
  placeholder?: string;
  foot?: ReactNode;
  empty?: ReactNode;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [drawn, setDrawn] = useState(ROWS);
  const limit = Math.max(drawn, active + ROWS / 2);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const current = items.find((i) => i.id === value);
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);

  const openMenu = () => {
    const chosen = items.findIndex((i) => i.id === value && !i.disabled);
    setActive(chosen >= 0 ? chosen : (enabled[0] ?? -1));
    setDrawn(ROWS);
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus({ preventScroll: true });
  };
  const commit = (i: number) => {
    const it = items[i];
    if (!it || it.disabled) return;
    close();
    if (it.id !== value) onChange(it.id);
  };
  // the next enabled row from the highlighted one (wraps)
  const step = (delta: number) => {
    if (!enabled.length) return;
    const at = enabled.indexOf(active);
    setActive(enabled[(at + delta + enabled.length) % enabled.length]);
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useSelectPopover(open, active, list, trigger);

  return (
    <div
      ref={root}
      className="select"
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="select-trigger"
        role="combobox"
        {...tip(title)}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        disabled={disabled}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={(e) =>
          onSelectKeyDown({
            e,
            open,
            active,
            enabled,
            openMenu,
            close,
            step,
            setActive,
            commit,
            setOpen,
          })
        }
      >
        <span className="select-value">
          {current ? (
            <>
              {current.icon}
              <span className="clip">{current.label}</span>
            </>
          ) : (
            <span className="clip t4">{placeholder ?? t("select.none")}</span>
          )}
        </span>
        {current?.tag && <span className="select-tag">{current.tag}</span>}
        <span className="select-chev">
          <Icon name="chevron-down" size={16} />
        </span>
      </button>
      {open && (
        <SelectListbox
          id={id}
          label={label}
          listRef={list}
          items={items}
          limit={limit}
          value={value}
          active={active}
          empty={empty}
          foot={foot}
          onMore={() => setDrawn(2 * limit)}
          onHover={setActive}
          onCommit={commit}
        />
      )}
    </div>
  );
}

/** Place the list under the trigger (or above it when there is more room) and keep the highlighted
 *  row scrolled into view. */
function useSelectPopover(
  open: boolean,
  active: number,
  listRef: RefObject<HTMLDivElement | null>,
  triggerRef: RefObject<HTMLButtonElement | null>,
) {
  useLayoutEffect(() => {
    const rows = listRef.current;
    const pop = rows?.closest<HTMLElement>("[popover]");
    const box = triggerRef.current;
    if (!open || !rows || !pop || !box) return;
    pop.showPopover();
    const place = () => {
      const at = rows.scrollTop;
      const rect = box.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const width = Math.min(window.innerWidth - 16, Math.max(rect.width, 216));
      pop.style.width = width + "px";
      pop.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + "px";
      pop.style.setProperty("--menu-room", "320px");
      const up = below < pop.offsetHeight && above > below;
      pop.style.setProperty("--menu-room", Math.min(320, up ? above : below) + "px");
      pop.style.top = (up ? rect.top - 4 - pop.offsetHeight : rect.bottom + 4) + "px";
      pop.toggleAttribute("data-above", up);
      rows.scrollTop = at;
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(box);
    resize.observe(pop); // rows that come or go while it is open
    // (its own rows scroll without moving it)
    const scrolled = (e: Event) => !pop.contains(e.target as Node) && place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", scrolled, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", scrolled, true);
      if (pop.matches(":popover-open")) pop.hidePopover();
    };
  }, [open, listRef, triggerRef]);

  useLayoutEffect(() => {
    const row = open ? listRef.current?.querySelectorAll<HTMLElement>("[role=option]")[active] : undefined;
    const menu = listRef.current;
    if (!row || !menu) return;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
    }
  }, [active, open, listRef]);
}

function onSelectKeyDown({
  e,
  open,
  active,
  enabled,
  openMenu,
  close,
  step,
  setActive,
  commit,
  setOpen,
}: {
  e: KeyboardEvent;
  open: boolean;
  active: number;
  enabled: number[];
  openMenu: () => void;
  close: (refocus?: boolean) => void;
  step: (delta: number) => void;
  setActive: (index: number) => void;
  commit: (index: number) => void;
  setOpen: (open: boolean) => void;
}) {
  if (e.nativeEvent.isComposing) return;
  if (!open) {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      openMenu();
    }
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    close();
  } else if (e.key === "Tab") {
    setOpen(false);
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    step(e.key === "ArrowDown" ? 1 : -1);
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    setActive((e.key === "Home" ? enabled[0] : enabled[enabled.length - 1]) ?? -1);
  } else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    // Ctrl/⌘ Enter belongs to the dialog (submit), not to the open list
    if (!e.ctrlKey && !e.metaKey) commit(active);
  }
}

function SelectListbox({
  id,
  label,
  listRef,
  items,
  limit,
  value,
  active,
  empty,
  foot,
  onMore,
  onHover,
  onCommit,
}: {
  id: string;
  label?: string;
  listRef: RefObject<HTMLDivElement | null>;
  items: SelectItem[];
  limit: number;
  value: string | null;
  active: number;
  empty?: ReactNode;
  foot?: ReactNode;
  onMore: () => void;
  onHover: (index: number) => void;
  onCommit: (index: number) => void;
}) {
  return (
    <div ref={leavesAsCopy} popover="manual" className="select-pop">
      <div className="menu select-menu">
        <div
          className="menu-list"
          role="listbox"
          id={id}
          aria-label={label}
          ref={listRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (limit < items.length && el.scrollHeight - el.scrollTop < 3 * el.clientHeight) onMore();
          }}
        >
          {items.slice(0, limit).map((it, i) => (
            // eslint-disable-next-line jsx-a11y-x/interactive-supports-focus -- WAI-ARIA combobox listbox uses aria-activedescendant while focus stays on the combobox trigger
            <div
              key={it.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={it.id === value}
              aria-disabled={it.disabled || undefined}
              className={`menu-item ${i === active ? "active" : ""}`}
              onPointerMove={() => !it.disabled && i !== active && onHover(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                onCommit(i);
              }}
            >
              <div>
                <div className="nm">
                  <span className="select-value">
                    {it.icon}
                    <span className="clip">{it.label}</span>
                  </span>
                  {it.tag && <span className="select-tag">{it.tag}</span>}
                </div>
                {it.desc && <div className="desc">{it.desc}</div>}
              </div>
              <span className="right">
                <Icon name="check" size={16} />
              </span>
            </div>
          ))}
          {!items.length && empty}
        </div>
        {Boolean(foot) && <div className="menu-foot">{foot}</div>}
      </div>
    </div>
  );
}
