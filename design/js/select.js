// Select: a trigger plus a popover list (used for models). The list floats under the
// trigger at the same width; the highlight follows the pointer; ↑↓ ↵ Esc work.
(() => {
  const { animate, $, $$, I, SPRING } = Q;

  /**
   * Mounts a select into `host`.
   * items: [{ id, label, desc?, tag? }]; value: selected id; lead: html before the label;
   * foot: html for the list footer; onChange(id).
   * Returns { set(items, value), loading(on) }.
   */
  function select(host, { items, value, lead = "", foot = "", onChange = () => {} }) {
    host.classList.add("select");
    host.innerHTML = `<button class="select-trigger" type="button"><span class="select-lead">${lead}</span><span class="select-value"></span><span class="select-chev">${I("chevron-down", "row")}</span></button><div class="select-pop"></div>`;
    const trigger = $(".select-trigger", host), pop = $(".select-pop", host);
    let open = false, sel = 0, busy = false;

    const current = () => items.find((it) => it.id === value) || items[0];
    const paintValue = () => {
      const it = current();
      $(".select-value", host).innerHTML = it ? `${it.label}${it.tag ? `<span class="select-tag">${it.tag}</span>` : ""}` : `<span class="t4">未选择</span>`;
    };
    const row = (it, i) => `<div class="menu-item" data-idx="${i}"><div><div class="nm">${it.label}${it.tag ? `<span class="select-tag">${it.tag}</span>` : ""}</div>${it.desc ? `<div class="desc">${it.desc}</div>` : ""}</div><span class="right">${it.id === value ? I("check", "inline") : ""}</span></div>`;
    const paintList = () => {
      pop.innerHTML = `<div class="menu select-menu"><div class="menu-list"><div class="menu-hl"></div>${busy ? `<div class="select-busy">${I("stage-active", "inline")}正在读取模型列表…</div>` : items.map(row).join("")}</div>${foot ? `<div class="menu-foot">${foot}</div>` : ""}</div>`;
      $$(".menu-item", pop).forEach((el) => {
        el.onmouseenter = () => { sel = +el.dataset.idx; moveHl(true); };
        el.onmousedown = (e) => { e.preventDefault(); choose(+el.dataset.idx); };
      });
      moveHl(false);
    };
    const moveHl = (spring) => {
      const el = $$(".menu-item", pop)[sel], hl = $(".menu-hl", pop);
      if (!el || !hl) return;
      hl.style.height = el.offsetHeight + "px";
      animate(hl, { y: el.offsetTop }, spring ? SPRING.follow : { duration: 0 });
    };
    const setOpen = (on) => {
      if (on === open) return;
      open = on;
      host.classList.toggle("open", on);
      animate($(".select-chev", host), { rotate: on ? 180 : 0 }, SPRING.snappy);
      if (on) {
        sel = Math.max(0, items.findIndex((it) => it.id === value));
        paintList();
        animate($(".menu", pop), { opacity: [0, 1], y: [-4, 0], scale: [0.98, 1] }, SPRING.pop);
      } else {
        const m = $(".menu", pop);
        if (m) animate(m, { opacity: 0, y: -3 }, { duration: 0.12 }).then(() => { if (!open) pop.innerHTML = ""; });
      }
    };
    const choose = (i) => {
      const it = items[i];
      if (!it) return;
      const changed = it.id !== value;
      value = it.id; paintValue(); setOpen(false); trigger.focus();
      if (changed) { animate($(".select-value", host), { opacity: [0.3, 1], x: [-3, 0] }, SPRING.snappy); onChange(it.id); }
    };

    trigger.onclick = () => setOpen(!open);
    trigger.onkeydown = (e) => {
      if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpen(true); return; }
      if (!open) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length; moveHl(true); }
      else if (e.key === "Enter") { e.preventDefault(); choose(sel); }
      else if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", (e) => { if (open && !host.contains(e.target)) setOpen(false); });

    paintValue();
    return {
      set(nextItems, nextValue, nextFoot = foot) { items = nextItems; value = nextValue; foot = nextFoot; paintValue(); if (open) paintList(); },
      loading(on) { busy = on; if (open) paintList(); },
      get value() { return value; },
    };
  }

  Q.select = select;
})();
