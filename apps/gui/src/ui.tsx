// Shared controls built on the design system's CSS: segmented control, select, dialog.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { animate } from "motion";
import { Icon } from "./design";

// ------------------------------------------------------------------ segmented control
// The thumb's two edges are separate springs: the edge in the direction of travel
// leads (stiff), the other follows (soft) — a liquid slide with no bounce.
const LEAD = { type: "spring", stiffness: 620, damping: 44 } as const;
const TRAIL = { type: "spring", stiffness: 260, damping: 30 } as const;

export interface SegOption<T extends string> {
  value: T;
  label: ReactNode;
}
export function Seg<T extends string>({ options, value, onChange, fill = false, small = false }: { options: SegOption<T>[]; value: T; onChange: (v: T) => void; fill?: boolean; small?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const edges = useRef({ l: 0, r: 0 });
  const target = useRef({ l: 0, r: 0 });
  const runs = useRef<{ stop: () => void }[]>([]);

  const valueRef = useRef(value);
  valueRef.current = value;
  const place = (spring: boolean) => {
    const btn = root.current?.querySelector<HTMLButtonElement>(`button[data-v="${CSS.escape(valueRef.current)}"]`);
    if (thumb.current) thumb.current.style.opacity = btn ? "" : "0";
    if (!btn || !thumb.current) return;
    const l2 = btn.offsetLeft, r2 = l2 + btn.offsetWidth;
    target.current = { l: l2, r: r2 };
    const paint = () => {
      thumb.current!.style.transform = `translateX(${edges.current.l - 3}px)`;
      thumb.current!.style.width = `${edges.current.r - edges.current.l}px`;
    };
    runs.current.forEach((r) => r.stop());
    runs.current = [];
    const e = edges.current;
    if (!spring || !(e.r > e.l)) {
      e.l = l2; e.r = r2;
      return paint();
    }
    const right = l2 > e.l;
    runs.current = [
      animate(e.l, l2, { ...(right ? TRAIL : LEAD), onUpdate: (v) => { e.l = v; paint(); } }),
      animate(e.r, r2, { ...(right ? LEAD : TRAIL), onUpdate: (v) => { e.r = v; paint(); } }),
    ];
  };
  const first = useRef(true);
  const prevValue = useRef(value);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      prevValue.current = value;
      place(false);
      return;
    }
    if (prevValue.current !== value) {
      prevValue.current = value;
      place(true);
      return;
    }
    const btn = root.current?.querySelector<HTMLButtonElement>(`button[data-v="${CSS.escape(value)}"]`);
    if (btn && (btn.offsetLeft !== target.current.l || btn.offsetLeft + btn.offsetWidth !== target.current.r)) {
      place(false);
    }
  });
  useLayoutEffect(() => () => { runs.current.forEach((run) => run.stop()); }, []);
  // Re-measure only on real size changes (fonts loading, window resizing). Attached once:
  // a fresh observer fires immediately, which would snap the thumb mid-spring.
  useEffect(() => {
    let last = "";
    const ro = new ResizeObserver(([entry]) => {
      const size = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
      if (last && size !== last) place(false);
      last = size;
    });
    if (root.current) ro.observe(root.current);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={root} className={`seg ${fill ? "seg--fill" : ""} ${small ? "seg--sm" : ""}`} role="tablist"
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>("button");
        const from = Array.from(buttons).indexOf(document.activeElement as HTMLButtonElement);
        const i = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : (from + (e.key === "ArrowRight" ? 1 : -1) + options.length) % options.length;
        e.preventDefault();
        buttons[i].focus();
        if (options[i].value !== value) onChange(options[i].value);
      }}>
      <span className="thumb" ref={thumb} />
      {options.map((o) => (
        <button key={o.value} data-v={o.value} className={o.value === value ? "on" : ""} role="tab" tabIndex={o.value === value ? 0 : -1} aria-selected={o.value === value}
          onPointerDown={(e) => { if (e.button === 0 && o.value !== value) onChange(o.value); }}
          onClick={() => o.value !== value && onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ select
export interface SelectItem {
  id: string;
  label: string;
  desc?: string;
  tag?: string;
}
export function Select({ items, value, onChange, placeholder = "未选择", foot, empty }: { items: SelectItem[]; value: string | null; onChange: (id: string) => void; placeholder?: string; foot?: ReactNode; empty?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hl = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const hlAnim = useRef<{ stop: () => void } | null>(null);
  const wasOpen = useRef(false);
  const current = items.find((i) => i.id === value);
  const openMenu = () => {
    setSel(Math.max(0, items.findIndex((i) => i.id === value)));
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  useLayoutEffect(() => {
    if (open) setSel((cur) => (items[cur] ? cur : Math.max(0, items.findIndex((i) => i.id === value))));
  }, [items.length, value]);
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
    if (!open) { wasOpen.current = false; hlAnim.current?.stop(); return; }
    const row = list.current?.querySelectorAll<HTMLElement>(".menu-item")[sel];
    if (!row || !hl.current) return;
    hl.current.style.height = row.offsetHeight + "px";
    const menu = list.current!;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
    hlAnim.current?.stop();
    if (!wasOpen.current) {
      wasOpen.current = true;
      hl.current.style.transform = `translateY(${row.offsetTop}px)`;
    } else {
      hlAnim.current = animate(hl.current, { y: row.offsetTop }, { type: "spring", stiffness: 900, damping: 60 });
    }
    return () => { hlAnim.current?.stop(); };
  }, [sel, open, items.length]);

  const choose = (i: number) => { const it = items[i]; if (it) { onChange(it.id); setOpen(false); } };
  return (
    <div ref={root} className={`select ${open ? "open" : ""}`}
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); trigger.current?.focus(); }
      }}>
      <button ref={trigger} type="button" className="select-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={(e) => {
          if (!open && ["ArrowDown", "Enter", " "].includes(e.key)) { e.preventDefault(); openMenu(); return; }
          if (!open) return;
          if (e.key === "Tab") { setOpen(false); return; }
          if (items.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setSel((sel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length); }
          else if (items.length && e.key === "Home") { e.preventDefault(); setSel(0); }
          else if (items.length && e.key === "End") { e.preventDefault(); setSel(items.length - 1); }
          else if (items.length && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); choose(sel); }
        }}>
        <span className="select-value">{current ? <>{current.label}{current.tag && <span className="select-tag">{current.tag}</span>}</> : <span className="t4">{placeholder}</span>}</span>
        <span className="select-chev" style={{ transform: open ? "rotate(180deg)" : "", transition: "transform 220ms var(--ease-standard)" }}><Icon name="chevron-down" size={16} /></span>
      </button>
      {open && (
        <div ref={popup} popover="manual" className="select-pop">
          <div className="menu select-menu pop-in">
            <div className="menu-list" role="listbox" ref={list}>
              {items.length > 0 && <div className="menu-hl" ref={hl} />}
              {items.map((it, i) => (
                <div key={it.id} role="option" tabIndex={-1} aria-selected={it.id === value} className="menu-item" onMouseEnter={() => setSel(i)} onMouseDown={(e) => { e.preventDefault(); choose(i); }}>
                  <div>
                    <div className="nm">{it.label}{it.tag && <span className="select-tag">{it.tag}</span>}</div>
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

// ------------------------------------------------------------------ dialog
export function DialogLayer({ title, onClose, children, palette = false }: { title: string; onClose: () => void; children: ReactNode; palette?: boolean }) {
  const layer = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = layer.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>(".dialog-body input, .dialog-body textarea, .palette input")?.focus();
    return () => dialog.close();
  }, []);
  return <dialog ref={layer} aria-label={title} className={`dialog-layer${palette ? " palette-layer" : ""}`}
    onCancel={(e) => { e.preventDefault(); onClose(); }}
    onMouseDown={(e) => e.target === e.currentTarget && onClose()}>{children}</dialog>;
}

export function Dialog({ title, onClose, children, foot, width = 480 }: { title: string; onClose: () => void; children: ReactNode; foot?: ReactNode; width?: number }) {
  return (
    <DialogLayer title={title} onClose={onClose}>
      <div className="dialog pop-in" style={{ width }}>
        <div className="dialog-head"><h4>{title}</h4><button className="icon-btn" aria-label="关闭" onClick={onClose}><Icon name="close" size={16} /></button></div>
        <div className="dialog-body">{children}</div>
        {foot && <div className="dialog-foot">{foot}</div>}
      </div>
    </DialogLayer>
  );
}

// ------------------------------------------------------------------ confirm
// In-app confirmation (instead of the browser's native confirm()). `ConfirmHost` is
// mounted once in App; `confirmAction` resolves true when the action is confirmed.
interface ConfirmRequest { title: string; body?: ReactNode; action: string; danger?: boolean; resolve: (ok: boolean) => void }
let openConfirm: ((r: ConfirmRequest) => void) | null = null;
export const confirmAction = (req: Omit<ConfirmRequest, "resolve">) =>
  new Promise<boolean>((resolve) => (openConfirm ? openConfirm({ ...req, resolve }) : resolve(false)));

export function ConfirmHost() {
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  useEffect(() => {
    openConfirm = setReq;
    return () => { openConfirm = null; };
  }, []);
  if (!req) return null;
  const done = (ok: boolean) => { req.resolve(ok); setReq(null); };
  return (
    <Dialog title={req.title} width={420} onClose={() => done(false)}
      foot={<><button className="btn btn--ghost" onClick={() => done(false)}>取消</button>
        <button className={`btn ${req.danger ? "btn--danger" : "btn--primary"}`} autoFocus onClick={() => done(true)}>{req.action}</button></>}>
      {req.body && <p className="confirm-body">{req.body}</p>}
    </Dialog>
  );
}

// ------------------------------------------------------------------ keys
// Keyboard hints are drawn, not typed: every glyph is a stroke path on a 12px-tall grid
// (x-height 4.6–9.6, caps 2.6–9.6), so keycaps read the same on every font and platform.
const GLYPH: Record<string, { w: number; d: string }> = {
  up: { w: 8, d: "M4 9.6V2.6M1.4 5.2 4 2.6l2.6 2.6" },
  down: { w: 8, d: "M4 2.6v7M1.4 7 4 9.6 6.6 7" },
  enter: { w: 10, d: "M8.4 2.6v3.6q0 1.6-1.6 1.6H1.6M3.8 5.6 1.6 7.8 3.8 10" },
  cmd: { w: 11, d: "M3.9 4.4h3.2v3.2H3.9zM3.9 4.4V3.2a1.2 1.2 0 1 0-1.2 1.2h1.2M7.1 4.4V3.2a1.2 1.2 0 1 1 1.2 1.2H7.1M3.9 7.6v1.2a1.2 1.2 0 1 1-1.2-1.2h1.2M7.1 7.6v1.2a1.2 1.2 0 1 0 1.2-1.2H7.1" },
  slash: { w: 7, d: "M1.6 2.6l3.8 7" },
  K: { w: 7.4, d: "M1.8 2.6v7M6 2.6 1.8 7.2M3.4 5.6l2.8 4" },
  c: { w: 6.6, d: "M5.4 5.4a2.5 2.5 0 1 0 0 3.2" },
  e: { w: 6.8, d: "M1.2 7.1h4.8a2.4 2.4 0 1 0-.7 1.8" },
  l: { w: 4, d: "M2 2.4v6.4q0 .8.8.8" },
  r: { w: 5.4, d: "M1.8 4.6v5M1.8 6.8q.5-2.2 2.9-2.1" },
  s: { w: 6.2, d: "M5 5.3q-.6-.8-1.9-.8-1.6 0-1.6 1.2 0 1 1.7 1.3 2 .4 2 1.5 0 1.2-1.8 1.2-1.5 0-2.1-1" },
  t: { w: 5.4, d: "M2.6 2.9v5.9q0 .8.9.8h.9M1.2 4.7h3.2" },
};
// a key is a named glyph or a word spelled from letter glyphs
const KEY_GLYPHS: Record<string, string[]> = {
  "↑": ["up"], "↓": ["down"], "↑↓": ["up", "down"], "↵": ["enter"], "⌘": ["cmd"], "\\": ["slash"],
  K: ["K"], Esc: ["e", "s", "c"], Ctrl: ["c", "t", "r", "l"],
};
export type KeyName = keyof typeof KEY_GLYPHS;

/** One keycap with a hand-drawn glyph. */
export function Key({ k }: { k: KeyName }) {
  let x = 0;
  const parts = KEY_GLYPHS[k].map((g) => { const p = <path key={x} transform={`translate(${x} 0)`} d={GLYPH[g].d} />; x += GLYPH[g].w; return p; });
  return (
    <span className="kbd" aria-label={k}>
      <svg className="kbd-glyph" viewBox={`0 0 ${x} 12`} width={x} height={12} aria-hidden>{parts}</svg>
    </span>
  );
}

export const EFFORT_CN: Record<string, string> = { none: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高", ultra: "极限" };

export const hhmm = (iso: string) => {
  const d = new Date(iso);
  return isNaN(+d) ? iso.slice(11, 16) : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
};
export const dayLabel = (iso: string) => {
  const d = new Date(iso);
  if (isNaN(+d)) return iso.slice(0, 10);
  const today = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const y = new Date(today); y.setDate(today.getDate() - 1);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return same(d, today) ? `今天 ${md}` : same(d, y) ? `昨天 ${md}` : d.getFullYear() === today.getFullYear() ? md : `${d.getFullYear()}年${md}`;
};

export const fileName = (p: string) => p.split(/[\\/]/).pop()!.replace(/^\d{8}-\d{9}-/, "");

/** A message as one calm line of text for previews: no markdown syntax, optional @boss strip. */
export const plain = (t: string, keepBoss = false) =>
  t
    .replace(/```[\s\S]*?```/g, " ")
    .replace(keepBoss ? /(?!)/ : /@boss\b\s*/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\|?[\s:|-]+\|[\s:|-]*$/gm, " ")
    .replace(/#card-(\d+)/g, "#$1")
    .replace(/[*`~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const previewText = (m: { text: string; attachments?: string[] }, keepBoss = false) =>
  plain(m.text, keepBoss) || (m.attachments?.length ? m.attachments.map(fileName).join("、") : "");
