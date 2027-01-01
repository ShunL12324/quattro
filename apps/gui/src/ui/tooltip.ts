// One tooltip for the whole app (design/js/interactions.js): any element with `data-tip` and an
// `aria-description` shows that text in a top-layer bubble, after a short hover, at once on
// keyboard focus, and on click for the "?" help button. Esc, leaving, scrolling, resizing or a right-click hide it.
let bubble: HTMLDivElement | null = null;
let anchor: Element | null = null;
let timer: number | undefined;
/** The last key was Esc: a focus that comes now is given back by what it closed, not moved there by hand. */
let escaped = false;

function hide() {
  clearTimeout(timer);
  if (bubble?.matches(":popover-open")) bubble.hidePopover();
  anchor = null;
}

/** Positions a tooltip bubble relative to its trigger. Compact rail controls open to the right of
 *  the rail so the bubble stays clear of adjacent stacked icons; everything else opens below (or
 *  above when near the bottom edge). */
export function tipPosition(
  el: HTMLElement,
  size: { w: number; h: number },
  viewport = { w: window.innerWidth, h: window.innerHeight },
) {
  const r = el.getBoundingClientRect();
  const { w, h } = size;
  const compactRail = el.closest(".desktop.compact .rail, .desktop.compact .brand");
  if (compactRail && !el.closest(".action-pop, .dialog-layer")) {
    const rail = compactRail.getBoundingClientRect();
    const x = Math.max(r.right, rail.right) + 6;
    const y = r.top + (r.height - h) / 2;
    return {
      left: Math.max(8, Math.min(viewport.w - w - 8, x)),
      top: Math.max(8, Math.min(viewport.h - h - 8, y)),
    };
  }
  // keep a hint beside its field, even at the edge of a narrow column or dialog
  const box = el.closest(".work-list, .dialog, .sheet-dialog")?.getBoundingClientRect();
  const x = r.left + (r.width - w) / 2;
  const local = box && box.width >= w + 16 ? Math.max(box.left + 8, Math.min(box.right - w - 8, x)) : x;
  const y = r.bottom + h + 16 <= viewport.h ? r.bottom + 6 : r.top - h - 6;
  return {
    left: Math.max(8, Math.min(viewport.w - w - 8, local)),
    top: Math.max(8, y),
  };
}

function show(el: HTMLElement, delay = 0) {
  hide();
  anchor = el;
  timer = window.setTimeout(() => {
    const tip = bubble!;
    if (!el.isConnected || !el.getClientRects().length || (delay && !el.matches(":hover"))) return hide();
    // an open menu stays clear: only its own items may show a tip
    const menu = document.querySelector(".action-pop:popover-open");
    if (menu && !el.closest(".action-pop")) return hide();
    // a tip that only repeats a label: shown while the label is cut off or hidden (a narrow rail)
    const label = el.hasAttribute("data-tip-clipped") ? (el.querySelector<HTMLElement>(".clip") ?? el) : null;
    // (a line's letters may reach past its box by a little; a whole line more is cut off)
    const cut = label && (label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight + 8);
    if (label?.getClientRects().length && !cut) return hide();
    const text = el.getAttribute("aria-description");
    if (!text) return hide();
    tip.textContent = text;
    tip.showPopover();
    const pos = tipPosition(el, { w: tip.offsetWidth, h: tip.offsetHeight });
    tip.style.left = pos.left + "px";
    tip.style.top = pos.top + "px";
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
  });
  document.addEventListener("pointerout", (e) => {
    if (!anchor || anchor.contains(e.relatedTarget as Node)) return;
    if (!anchor.contains(e.target as Node)) return;
    clearTimeout(timer);
    timer = window.setTimeout(hide, 120);
  });
  document.addEventListener("focusin", (e) => {
    const el = tipOf(e.target);
    // (a tip shown for a focus given back would take the next Esc from the page or dialog under it)
    if (el && !escaped && (e.target as Element).matches(":focus-visible")) show(el);
  });
  document.addEventListener("focusout", (e) => {
    if (anchor?.contains(e.target as Node)) hide();
  });
  document.addEventListener("click", (e) => {
    const help = e.target instanceof Element ? e.target.closest<HTMLElement>(".field-help") : null;
    if (help) show(help);
    else hide();
  });
  document.addEventListener(
    "keydown",
    (e) => {
      escaped = e.key === "Escape";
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
  // a right-click opens a menu where the tip is
  document.addEventListener("contextmenu", hide, true);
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
