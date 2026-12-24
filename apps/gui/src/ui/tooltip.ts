// One tooltip for the whole app (design/js/interactions.js): any element with `data-tip` and an
// `aria-description` shows that text in a top-layer bubble, after a short hover, at once on
// keyboard focus, and on click for the "?" help button. Esc, leaving, scrolling or resizing hide it.
let bubble: HTMLDivElement | null = null;
let anchor: Element | null = null;
let timer: number | undefined;

function hide() {
  clearTimeout(timer);
  if (bubble?.matches(":popover-open")) bubble.hidePopover();
  anchor = null;
}

function show(el: HTMLElement, delay = 0) {
  hide();
  anchor = el;
  timer = window.setTimeout(() => {
    const tip = bubble!;
    if (!el.isConnected || !el.getClientRects().length || (delay && !el.matches(":hover"))) return hide();
    // a tip that only repeats a label: shown while the label is cut off or hidden (a narrow rail)
    const label = el.hasAttribute("data-tip-clipped") ? (el.querySelector<HTMLElement>(".clip") ?? el) : null;
    if (label?.getClientRects().length && label.scrollWidth <= label.clientWidth) return hide();
    const text = el.getAttribute("aria-description");
    if (!text) return hide();
    tip.textContent = text;
    tip.showPopover();
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    // keep a hint beside its field, even at the edge of a narrow column or dialog
    const box = el.closest(".work-list, .dialog, .sheet-dialog")?.getBoundingClientRect();
    const x = r.left + (r.width - w) / 2;
    const local = box && box.width >= w + 16 ? Math.max(box.left + 8, Math.min(box.right - w - 8, x)) : x;
    const y = r.bottom + h + 16 <= window.innerHeight ? r.bottom + 6 : r.top - h - 6;
    tip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, local)) + "px";
    tip.style.top = Math.max(8, y) + "px";
  }, delay);
}

/** Installs the listeners once (main.tsx). */
export function installTooltip() {
  if (bubble) return;
  bubble = document.createElement("div");
  bubble.className = "info-tip";
  bubble.popover = "manual";
  bubble.setAttribute("role", "tooltip");
  document.body.append(bubble);
  const tipOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>("[data-tip]") : null);
  document.addEventListener("pointerover", (e) => {
    const el = tipOf(e.target);
    if (e.pointerType === "touch" || el === anchor) return;
    if (el) show(el, 350);
    else if (e.target === bubble) clearTimeout(timer);
  });
  document.addEventListener("pointerout", (e) => {
    if (!anchor || anchor.contains(e.relatedTarget as Node) || e.relatedTarget === bubble) return;
    if (!anchor.contains(e.target as Node) && e.target !== bubble) return;
    clearTimeout(timer);
    timer = window.setTimeout(hide, 120);
  });
  document.addEventListener("focusin", (e) => {
    const el = tipOf(e.target);
    if (el && (e.target as Element).matches(":focus-visible")) show(el);
  });
  document.addEventListener("focusout", (e) => {
    if (anchor?.contains(e.target as Node)) hide();
  });
  document.addEventListener("click", (e) => {
    const help = e.target instanceof Element ? e.target.closest<HTMLElement>(".field-help") : null;
    if (help) show(help);
    else if (e.target !== bubble) hide();
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (!anchor) return;
      // a tip shown for the focused control: Esc closes the tip only, not the dialog or menu under
      // it (its keydown default is the cancel)
      const focused = anchor.contains(document.activeElement);
      if (e.key === "Escape" && focused && bubble?.matches(":popover-open")) {
        e.preventDefault();
        e.stopPropagation();
        hide();
        return;
      }
      // a hover tip gives way to any key: typing elsewhere, and an Esc that belongs to what is open
      if (!focused) hide();
    },
    true,
  );
  document.addEventListener(
    "scroll",
    (e) => {
      if (anchor && (e.target as Node).contains?.(anchor) && bubble?.matches(":popover-open")) hide();
    },
    true,
  );
  window.addEventListener("resize", hide);
  window.addEventListener("blur", hide);
}

/** Props that give any element the shared tooltip: `<span {...tip(text)}>`. `clipped`: only while
 *  the element's `.clip` label (or the element itself) is cut off or hidden, for a tip that just
 *  repeats it. Returns `{}` when `text` is empty so optional tooltips can spread unconditionally. */
export function tip(text?: string | null, { clipped = false } = {}) {
  if (!text) return {};
  return clipped
    ? { "data-tip": "", "data-tip-clipped": "", "aria-description": text }
    : { "data-tip": "", "aria-description": text };
}
