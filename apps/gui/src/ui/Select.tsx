// Select: a trigger plus a floating, keyboard-driven list.
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { animate } from "../design/motion";
export interface SelectItem {
  id: string;
  label: string;
  desc?: string;
  tag?: string;
}

export function Select({
  items,
  value,
  onChange,
  placeholder,
  foot,
  empty,
}: {
  items: SelectItem[];
  value: string | null;
  onChange: (id: string) => void;
  placeholder?: string;
  foot?: ReactNode;
  empty?: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hl = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const hlAnim = useRef<Animation | undefined>(undefined);
  const wasOpen = useRef(false);
  const current = items.find((i) => i.id === value);
  // the highlighted row; falls back to the current value if the list changed under it
  const cur = items[sel]
    ? sel
    : Math.max(
        0,
        items.findIndex((i) => i.id === value),
      );
  const openMenu = () => {
    setSel(
      Math.max(
        0,
        items.findIndex((i) => i.id === value),
      ),
    );
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  useLayoutEffect(() => {
    const pop = popup.current;
    const triggerEl = root.current;
    if (!open || !pop || !triggerEl) return;
    pop.showPopover();
    const place = () => {
      const rect = triggerEl.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      const menu = pop.firstElementChild as HTMLElement;
      const list = menu.querySelector<HTMLElement>(".menu-list")!;
      const naturalHeight = menu.offsetHeight + list.scrollHeight - list.clientHeight;
      const up = below < naturalHeight && above > below;
      pop.style.left = rect.left + "px";
      pop.style.width = rect.width + "px";
      pop.style.top = up ? "auto" : rect.bottom + 6 + "px";
      pop.style.bottom = up ? window.innerHeight - rect.top + 6 + "px" : "auto";
      pop.style.setProperty("--menu-room", Math.max(0, up ? above : below) + "px");
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(triggerEl);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      pop.hidePopover();
    };
  }, [open, items.length]);

  useLayoutEffect(() => {
    if (!open) {
      wasOpen.current = false;
      hlAnim.current?.cancel();
      return;
    }
    const row = list.current?.querySelectorAll<HTMLElement>(".menu-item")[cur];
    if (!row || !hl.current) return;
    hl.current.style.height = row.offsetHeight + "px";
    const menu = list.current!;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
    hlAnim.current?.cancel();
    if (!wasOpen.current) {
      wasOpen.current = true;
      hl.current.style.transform = `translateY(${row.offsetTop}px)`;
    } else {
      // the highlight travels to the next row with the design's step (design/js/kit.js animate)
      const from = hl.current.style.transform;
      const to = `translateY(${row.offsetTop}px)`;
      hl.current.style.transform = to;
      hlAnim.current = animate(hl.current, [{ transform: from }, { transform: to }], "fade", "ease");
    }
    return () => {
      hlAnim.current?.cancel();
    };
  }, [cur, open, items.length]);

  const choose = (i: number) => {
    const it = items[i];
    if (it) {
      onChange(it.id);
      setOpen(false);
    }
  };
  return (
    <div
      ref={root}
      className={`select ${open ? "open" : ""}`}
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={(e) => {
          if (!open && ["ArrowDown", "Enter", " "].includes(e.key)) {
            e.preventDefault();
            openMenu();
            return;
          }
          if (!open) return;
          if (e.key === "Tab") {
            setOpen(false);
            return;
          }
          if (items.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setSel((cur + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
          } else if (items.length && e.key === "Home") {
            e.preventDefault();
            setSel(0);
          } else if (items.length && e.key === "End") {
            e.preventDefault();
            setSel(items.length - 1);
          } else if (items.length && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            choose(cur);
          }
        }}
      >
        <span className="select-value">
          {current ? (
            <>
              {current.label}
              {current.tag && <span className="select-tag">{current.tag}</span>}
            </>
          ) : (
            <span className="t4">{placeholder ?? t("select.none")}</span>
          )}
        </span>
        <span
          className="select-chev"
          style={{ transform: open ? "rotate(180deg)" : "", transition: "transform 220ms var(--ease-standard)" }}
        >
          <Icon name="chevron-down" size={16} />
        </span>
      </button>
      {open && (
        <div ref={popup} popover="manual" className="select-pop">
          <div className="menu select-menu pop-in">
            <div className="menu-list" role="listbox" ref={list}>
              {items.length > 0 && <div className="menu-hl" ref={hl} />}
              {items.map((it, i) => (
                <div
                  key={it.id}
                  role="option"
                  tabIndex={-1}
                  aria-selected={it.id === value}
                  className="menu-item"
                  onMouseEnter={() => setSel(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(i);
                  }}
                >
                  <div>
                    <div className="nm">
                      {it.label}
                      {it.tag && <span className="select-tag">{it.tag}</span>}
                    </div>
                    {it.desc && <div className="desc">{it.desc}</div>}
                  </div>
                  <span className="right">{it.id === value && <Icon name="check" size={14} />}</span>
                </div>
              ))}
              {!items.length && empty}
            </div>
            {foot && <div className="menu-foot">{foot}</div>}
          </div>
        </div>
      )}
    </div>
  );
}
