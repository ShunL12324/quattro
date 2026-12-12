/* Local library specimen. No data leaves the preview. */
(() => {
  const { $, all, i, btn, animate, roll } = Q;
  const entries = [
    ["四季布偶.svg", "82 KB", "image"],
    ["尺寸说明.md", "1.2 KB"],
    ["协作约定.md", "2.4 KB"],
    ["桌面端 0.1.19.md", "3.7 KB"],
  ];
  function organizer() {
    return `<div class="organizer stack">
   <div class="spread">${btn("资料", "back", "reply", "mini ghost")}<small>整理预览</small></div>
   <button class="line collection" data-act="collect" disabled>${i("folder", 21)}<span class="fill">设计归档</span><span class="folder-count">0</span></button>
   <div class="batch-head spread"><span class="line"><b class="selected-count">0</b> 项已选</span>
    <span class="line">${btn("移入归档", "collect", "folder", "mini", "disabled")}${btn("移除", "discard", "trash", "mini", "disabled")}</span></div>
   <div class="batch-list">${entries
     .map(
       ([
         name,
         size,
         icon,
       ]) => `<div class="slot"><button draggable="true" class="line candidate" data-act="pickFile" aria-pressed="false">
    <span class="tick">${i("check", 14)}</span>${i(icon || "file", 18)}<span class="clip fill">${name}</span><small>${size}</small></button></div>`,
     )
     .join("")}</div>
   <small class="hint">选择文件后，可拖到上方的文件夹。</small>
   </div>`;
  }
  const chosen = (host) => all(".slot:not(.packed) [aria-pressed=true]", host);
  // Keep the paper behind each label visible after the text fades. Reverse the
  // same path on undo, independently of the list's collapsing layout boxes.
  function layers(anchor, distances, reverse) {
    if (Q.reduced()) return;
    distances.slice(1).forEach((dy, index) => {
      const paper = document.createElement("span");
      paper.className = "paper-layer";
      paper.style.zIndex = String(-index);
      anchor.append(paper);
      const gap = (index + 1) * 10;
      const frames = [
        { opacity: 0.55, transform: "translateY(" + dy + "px)" },
        { opacity: 0.85, transform: "translateY(" + gap + "px) scaleX(" + (1 - 0.045 * (index + 1)) + ")" },
        { opacity: 0, transform: "translateY(0) scaleX(.87)" },
      ];
      const run = animate(paper, reverse ? frames.reverse() : frames, 400, "flow");
      run.onfinish = run.oncancel = () => paper.remove();
    });
  }
  function update(host) {
    const n = chosen(host).length;
    roll($(".selected-count", host), n);
    all(".batch-head button", host).forEach((b) => (b.disabled = !n));
    $(".batch-head", host).classList.toggle("active", !!n);
    $(".collection", host).disabled = !n;
  }
  function pick(b) {
    const on = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", on);
    if (on) Q.iconMotion($("svg", b), true);
    update(b.closest(".organizer"));
  }
  function pack(host, move) {
    const items = chosen(host);
    if (!items.length) return;
    const first = items[0].parentElement;
    const folder = $(".collection", host);
    const positions = items.map((el) => el.getBoundingClientRect());
    const target = folder.getBoundingClientRect();
    const undo = document.createElement("div");
    undo.className = "batch-undo spread";
    undo.innerHTML = `<span class="line" role="status">${i(move ? "folder" : "trash")}已${move ? "归档" : "移除"} ${items.length} 项</span>${btn("撤销", "unpack", "retry", "mini ghost")}`;
    undo.items = items;
    undo.moved = move;
    undo.distances = positions.map((r) => r.top - positions[0].top);
    first.append(undo);
    layers(first, undo.distances, false);
    items.forEach((item, j) => {
      const slot = item.parentElement;
      slot.classList.add("packed");
      item.inert = true;
      if (!move || Q.reduced()) return;
      const here = positions[j];
      const card = document.createElement("span");
      card.className = "paper-flight";
      card.innerHTML = i("file", 17);
      card.style.cssText = `left:${here.x + 30}px;top:${here.y + 6}px`;
      document.body.append(card);
      const run = animate(
        card,
        [
          { transform: "none" },
          { transform: `translate(23px,${positions[0].y - here.y - 6}px) rotate(${(j - 1) * 8}deg)`, offset: 0.42 },
          { transform: `translate(-18px,${target.y - here.y + 5}px) scale(.3)` },
        ],
        "shift",
        "flow",
        j * 18,
      );
      run.onfinish = run.oncancel = () => card.remove();
    });
    animate(
      undo,
      [
        { opacity: 0, scale: ".94", translate: "0 6px" },
        { opacity: 1, scale: "1", translate: "none" },
      ],
      "step",
      "ease",
      65,
    );
    update(host);
    const count = $(".folder-count", host);
    if (move) {
      roll(count, Number(count.dataset.value || 0) + items.length);
      animate(
        folder,
        [{ scale: "1" }, { scale: "1.025", background: Q.token("surface-press") }, { scale: "1" }],
        "step",
        "ease",
        300,
      );
    }
    $("button", undo).focus({ preventScroll: true });
  }
  function unpack(undo, host) {
    layers(undo.parentElement, undo.distances, true);
    for (const item of undo.items) {
      item.parentElement.classList.remove("packed");
      item.inert = false;
    }
    if (undo.moved) {
      const count = $(".folder-count", host);
      roll(count, Number(count.dataset.value) - undo.items.length);
    }
    undo.items[0].focus({ preventScroll: true });
    undo.inert = true;
    undo.classList.add("departed");
    const run = animate(
      undo,
      [
        { opacity: 1, scale: "1" },
        { opacity: 0, scale: ".96" },
      ],
      "fade",
    );
    if (run) run.onfinish = () => undo.remove();
    else undo.remove();
    update(host);
  }
  document.addEventListener("click", (e) => {
    const host = e.target.closest(".organizer");
    const b = e.target.closest("button");
    if (!host || !b) return;
    switch (b.dataset.act) {
      case "pickFile":
        pick(b);
        break;
      case "collect":
      case "discard":
        pack(host, b.dataset.act === "collect");
        break;
      case "unpack":
        unpack(b.closest(".batch-undo"), host);
        break;
      default:
        return;
    }
    e.stopImmediatePropagation();
  });
  let dragging;
  document.addEventListener("dragstart", (e) => {
    const b = e.target.closest(".candidate");
    if (!b) return;
    if (b.getAttribute("aria-pressed") === "false") pick(b);
    dragging = b.closest(".organizer");
    dragging.classList.add("dragging");
    e.dataTransfer.setData(
      "text/plain",
      chosen(dragging)
        .map((el) => $(".clip", el).textContent)
        .join("\n"),
    );
    e.dataTransfer.effectAllowed = "move";
  });
  document.addEventListener("dragover", (e) => {
    if (dragging && e.target.closest(".collection")?.closest(".organizer") === dragging) e.preventDefault();
  });
  document.addEventListener("drop", (e) => {
    if (!dragging || e.target.closest(".collection")?.closest(".organizer") !== dragging) return;
    e.preventDefault();
    pack(dragging, true);
  });
  document.addEventListener("dragend", () => {
    dragging?.classList.remove("dragging");
    dragging = null;
  });
  Q.organizer = organizer;
})();
