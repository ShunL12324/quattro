// Preview counterpart of the app's Select. The value changes only on commit.
(() => {
  const { $, all, esc, i } = Q;
  let nextId = 0;
  function choice(label, options, value, attrs = "", foot = "") {
    const id = "options-" + ++nextId;
    const current = options.find((o) => o.id === value) || options[0];
    const name = (o) => `${o.icon || ""}<span class="clip">${esc(o.name)}</span>`;
    const tagged = (o) => o.tag ? `<span class="select-tag">${esc(o.tag)}</span>` : "";
    const item = (o, index) =>
      `<div id="${id}-${index}" role="option" class="menu-item" data-value="${esc(o.id)}" ${o.note && o.tag ? "data-note" : ""} aria-selected="${o === current}" ${o.disabled ? 'aria-disabled="true"' : ""}>
        <div><div class="nm"><span class="select-value">${name(o)}</span>${tagged(o)}</div>
        ${o.desc ? `<div class="desc">${esc(o.desc)}</div>` : ""}</div>
        <span class="right">${i("check", "row")}</span></div>`;
    return `<div class="select">
      <button type="button" class="select-trigger" role="combobox" aria-label="${esc(label)}" aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}" value="${esc(current.id)}" ${attrs}>
        <span class="select-value">${name(current)}</span>${current.note ? tagged(current) : ""}
        <span class="select-chev">${i("chevron-down", "row")}</span>
      </button>
      <div class="select-pop" popover="auto"><div class="menu select-menu">
        <div class="menu-list" role="listbox" aria-label="${esc(label)}" id="${id}">${options.map(item).join("")}</div>
        ${foot ? `<div class="menu-foot">${foot}</div>` : ""}
      </div></div></div>`;
  }
  function setChoice(button, value) {
    const menu = button.nextElementSibling;
    const items = all('[role="option"]', menu);
    const match = items.find((item) => item.dataset.value === value);
    if (!match) return;
    button.value = value;
    $(".select-value", button).innerHTML = $(".select-value", match).innerHTML;
    $(".select-tag", button)?.remove();
    if (match.hasAttribute("data-note")) $(".select-chev", button).before($(".select-tag", match).cloneNode(true));
    for (const item of items) item.setAttribute("aria-selected", String(item === match));
  }
  function mark(item) {
    if (!item || item.getAttribute("aria-disabled") === "true") return;
    const popup = item.closest(".select-pop");
    $(".active", popup)?.classList.remove("active");
    item.classList.add("active");
    popup.previousElementSibling.setAttribute("aria-activedescendant", item.id);
    const list = item.parentElement;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }
  function open(button) {
    const popup = button.nextElementSibling;
    button.popoverTargetElement = popup;
    popup.onbeforetoggle = (e) => {
      button.setAttribute("aria-expanded", String(e.newState === "open"));
      if (e.newState === "closed") button.removeAttribute("aria-activedescendant");
    };
    button.focus({ preventScroll: true });
    const box = button.getBoundingClientRect();
    const below = innerHeight - box.bottom - 12;
    const above = box.top - 12;
    const width = Math.min(innerWidth - 16, Math.max(box.width, 216));
    popup.style.width = width + "px";
    popup.style.left = Math.max(8, Math.min(box.left, innerWidth - width - 8)) + "px";
    popup.style.setProperty("--menu-room", "320px");
    popup.showPopover({ source: button });
    const up = below < popup.offsetHeight && above > below;
    popup.style.setProperty("--menu-room", Math.min(320, up ? above : below) + "px");
    popup.toggleAttribute("data-above", up);
    popup.style.top = (up ? box.top - 4 - popup.offsetHeight : box.bottom + 4) + "px";
    mark($('[aria-selected="true"]:not([aria-disabled])', popup) || $('[role="option"]:not([aria-disabled])', popup));
  }
  function commit(item) {
    if (!item || item.hasAttribute("aria-disabled")) return;
    const popup = item.closest(".select-pop");
    const button = popup.previousElementSibling;
    popup.hidePopover();
    button.focus({ preventScroll: true });
    if (button.value === item.dataset.value) return;
    setChoice(button, item.dataset.value);
    button.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const active = () => $(".select-pop:popover-open");
  document.addEventListener("pointermove", (e) => {
    const item = e.target.closest(".select-pop [role=option]");
    if (item && !item.classList.contains("active")) mark(item);
  });
  document.addEventListener("click", (e) => {
    const trigger = e.target.closest(".select-trigger");
    if (trigger) {
      e.preventDefault();
      if (trigger.nextElementSibling === active()) active().hidePopover();
      else open(trigger);
    } else commit(e.target.closest(".select-pop [role=option]"));
  });
  document.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (active() && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const segment = e.target.closest(":is(.seg, .tabs) button[aria-pressed]");
    if (segment && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      const items = all("button:not(:disabled)", segment.parentElement);
      const index = items.indexOf(segment);
      const delta = e.key === "ArrowLeft" ? -1 : 1;
      const next = e.key === "Home" ? items[0] : e.key === "End" ? items.at(-1) : items[(index + delta + items.length) % items.length];
      e.preventDefault();
      next.focus({ preventScroll: true });
      next.click();
      return;
    }
    const trigger = e.target.closest(".select-trigger") || e.target.closest(".select-pop")?.previousElementSibling;
    if (!trigger) return;
    const popup = trigger.nextElementSibling;
    if (popup !== active()) {
      if (["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        open(trigger);
      }
      return;
    }
    const foot = $(".menu-foot button", popup);
    if (e.key === "Tab" && e.target === trigger && foot && !e.shiftKey) {
      e.preventDefault();
      foot.focus();
      return;
    }
    if (e.key === "Tab") {
      popup.hidePopover();
      trigger.focus({ preventScroll: true });
      return;
    }
    if (e.target !== trigger && e.key !== "Escape") return;
    const items = all('[role=option]:not([aria-disabled])', popup);
    const index = items.indexOf($(".active", popup));
    if (e.key === "Escape") {
      popup.hidePopover();
      trigger.focus({ preventScroll: true });
    } else if (e.key === "Home") mark(items[0]);
    else if (e.key === "End") mark(items.at(-1));
    else if (e.key === "ArrowDown") mark(items[index + 1]);
    else if (e.key === "ArrowUp") mark(items[index - 1]);
    else if (e.key === "Enter" || e.key === " ") commit(items[index]);
    else if (e.key.length === 1) {
      const ordered = [...items.slice(index + 1), ...items.slice(0, index + 1)];
      mark(ordered.find((o) => o.innerText.trim().toLowerCase().startsWith(e.key.toLowerCase())));
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  });
  document.addEventListener("scroll", (e) => {
    const popup = active();
    if (popup && e.target.contains(popup.previousElementSibling)) popup.hidePopover();
  }, true);
  window.addEventListener("resize", () => active()?.hidePopover());
  Object.assign(Q, { choice, setChoice });
})();
