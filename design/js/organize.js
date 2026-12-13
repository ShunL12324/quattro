/* Local library specimen. No data leaves the preview. */
(() => {
  const { $, all, i, btn, esc, animate, roll } = Q;
  const topLevel = "资料（顶层）";
  const parent = (path) => path.slice(0, path.lastIndexOf("/") + 1);
  const basename = (path) => path.slice(parent(path).length);
  const label = (dir) => dir.slice(0, -1) || topLevel;
  // Document IDs stay fixed while paths change. Each preview owns its own copy.
  function library() {
    return {
      last: "",
      docs: [
        ["设计/四季布偶.svg", "82 KB", "成员头像 · 五个示例", "mira", "今天 14:19"],
        ["设计/尺寸说明.md", "1.2 KB", "小尺寸轮廓与留白", "iris", "昨天 17:04"],
        ["协作约定.md", "2.4 KB", "任务分工、命名和发版前的检查项", "lead", "今天 10:15"],
        ["发版记录/桌面端 0.1.19.md", "3.7 KB", "远程文件、群资料与同步", "kai", "昨天 16:20"],
      ].map(([path, size, info, by, time]) => ({ id: basename(path), path, size, info, by, time })),
    };
  }
  function folders(docs) {
    const dirs = new Set([""]);
    for (const { path } of docs) {
      if (!path) continue;
      for (let dir = parent(path); dir; dir = parent(dir.slice(0, -1))) dirs.add(dir);
    }
    return dirs;
  }
  const countIn = (docs, dir) => docs.filter((d) => d.path && parent(d.path) === dir).length;
  function options(docs, dir) {
    const list = [...folders(docs).add(dir)].map((id) => ({ id, name: label(id), icon: i("folder", 16) }));
    list.push({ id: "+", name: "新建文件夹…", icon: i("plus", 16) });
    return Q.choice("目标文件夹", list, dir, Q.tip("选择要移入的文件夹，也可把资料拖到这里。"));
  }
  function organizer({ docs, last } = library()) {
    const dir = folders(docs).has(last) ? last : "";
    return `<div class="organizer stack">
   <div class="spread">${btn("资料", "back", "reply", "mini ghost back")}<small>整理资料</small></div>
   <div class="line collection" data-dir="${esc(dir)}">
    ${options(docs, dir)}<span class="folder-count">${countIn(docs, dir)}</span>
   </div>
   <form class="line new-folder" hidden>
    <input class="input fill" aria-label="新建文件夹" placeholder="新文件夹名" required>
    ${btn("取消", "cancelFolder", "", "mini ghost", 'type="button"')}<button type="submit" class="btn mini">选定</button>
   </form>
   <div class="batch-head spread"><span class="line"><b class="selected-count">0</b> 项已选</span>
    <span class="line">${btn("移入", "collect", "folder", "mini", "disabled")}${btn("移除", "discard", "trash", "mini", "disabled")}</span></div>
   <div class="batch-list">${docs.filter((d) => d.path)
     .map(
       ({ id, path, size }) => `<div class="slot"><button draggable="true" role="checkbox" class="line candidate" data-act="pickFile" data-id="${esc(id)}" title="${esc(path)}" aria-checked="false">
    <span class="tick" aria-hidden="true">${i("check", 14)}</span>${i(id.endsWith(".svg") ? "image" : "file", 18)}
    <span class="clip fill">${esc(path)}</span>
    <small>${size}</small></button></div>`,
     )
     .join("") || "<small>暂无资料</small>"}</div>
   <small class="hint" role="status" hidden></small>
   </div>`;
  }
  const dataFor = (host) => ((host.closest(".desktop") || host).library ??= library());
  const entry = (host, b = host) => dataFor(host).docs.find((d) => d.id === b.dataset.id);
  const valid = (path) => path.split("/").every((s) => s && !/^\.|[. ]$|[\x00-\x1F<>:"|?*]/.test(s));
  const normalize = (name) => name.trim().replaceAll("\\", "/");
  // Reject the whole batch before changing any row, including on undo.
  function applyPaths(docs, changes) {
    const next = docs.map((d) => changes.has(d) ? changes.get(d) : d.path).filter(Boolean);
    if (new Set(next).size !== next.length || next.some((p) => next.some((q) => q.startsWith(p + "/")))) return false;
    for (const [doc, path] of changes) doc.path = path;
    return true;
  }
  function hint(host, text, error = false) {
    const note = $(".hint", host);
    note.classList.toggle("alert", error);
    note.hidden = !text;
    note.textContent = text;
  }
  function destination(host, dir) {
    const row = $(".collection", host);
    const { docs } = dataFor(host);
    row.dataset.dir = dir;
    const focused = row.contains(document.activeElement);
    $(".select", row).outerHTML = options(docs, dir);
    if (focused) $(".select-trigger", row).focus({ preventScroll: true });
    roll($(".folder-count", row), countIn(docs, dir));
    $(".new-folder", host).hidden = true;
    row.hidden = false;
    update(host);
  }
  document.addEventListener("change", (e) => {
    if (!e.target.matches(".collection .select-trigger")) return;
    const host = e.target.closest(".organizer");
    if (e.target.value !== "+") return destination(host, e.target.value);
    $(".collection", host).hidden = true;
    const form = $(".new-folder", host);
    form.hidden = false;
    form.reset();
    $("input", form).focus();
    update(host);
  });
  function finishFolder(host, dir = $(".collection", host).dataset.dir) {
    destination(host, dir);
    $(".collection .select-trigger", host).focus({ preventScroll: true });
  }
  document.addEventListener("submit", (e) => {
    if (!e.target.matches(".new-folder")) return;
    e.preventDefault();
    const host = e.target.closest(".organizer");
    const name = normalize($("input", e.target).value);
    if (!valid(name)) return hint(host, "请输入有效的文件夹名，例如「设计/归档」。", true);
    if (dataFor(host).docs.some((d) => d.path === name)) return hint(host, "已有同名资料，请换个名称。", true);
    finishFolder(host, name + "/");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.isComposing || !e.target.closest(".new-folder")) return;
    e.stopImmediatePropagation();
    finishFolder(e.target.closest(".organizer"));
  });
  const chosen = (host) => all(".slot:not(.packed) [aria-checked=true]", host);
  const movable = (host) => chosen(host).filter((b) => parent(entry(host, b).path) !== $(".collection", host).dataset.dir);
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
    const naming = !$(".new-folder", host).hidden;
    const skipped = n - movable(host).length;
    roll($(".selected-count", host), n);
    $("[data-act=discard]", host).disabled = !n || naming;
    $("[data-act=collect]", host).disabled = skipped === n || naming;
    $(".batch-head", host).classList.toggle("active", !!n);
    if (naming) hint(host, "首次移入资料时创建文件夹。");
    else if (skipped) hint(host, skipped === n ? "所选资料都在这个文件夹里。" : `移入时会跳过已在此处的 ${skipped} 项。`);
    else hint(host, "");
  }
  function pick(b) {
    const on = b.getAttribute("aria-checked") !== "true";
    b.setAttribute("aria-checked", on);
    if (on) Q.iconMotion($("svg", b), true);
    update(b.closest(".organizer"));
  }
  function pack(host, move) {
    const items = move ? movable(host) : chosen(host);
    if (!items.length || !$(".new-folder", host).hidden) return;
    const first = items[0].parentElement;
    const folder = $(".collection", host);
    const dir = folder.dataset.dir;
    const data = dataFor(host);
    const before = new Map(items.map((item) => {
      const doc = entry(host, item);
      return [doc, doc.path];
    }));
    const changes = new Map([...before].map(([doc, path]) => [doc, move ? dir + basename(path) : null]));
    if (!applyPaths(data.docs, changes)) return hint(host, "目标位置有同名资料，请改名或选择其他文件夹。", true);
    if (move) data.last = dir;
    const positions = items.map((el) => el.getBoundingClientRect());
    const target = folder.getBoundingClientRect();
    const undo = document.createElement("div");
    undo.className = "batch-undo spread";
    undo.innerHTML = `<span class="line" role="status">${i(move ? "folder" : "trash")}已${move ? "移入" : "移除"} ${items.length} 项</span>${btn("撤销", "unpack", "retry", "mini ghost")}`;
    undo.items = items;
    undo.before = before;
    undo.distances = positions.map((r) => r.top - positions[0].top);
    first.append(undo);
    layers(first, undo.distances, false);
    items.forEach((item, j) => {
      const slot = item.parentElement;
      slot.classList.add("packed");
      item.inert = true;
      item.setAttribute("aria-checked", "false");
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
    destination(host, dir);
    if (move) {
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
    if (!applyPaths(dataFor(host).docs, undo.before)) return hint(host, "原位置已有同名资料，无法撤销。", true);
    layers(undo.parentElement, undo.distances, true);
    for (const item of undo.items) {
      item.parentElement.classList.remove("packed");
      item.inert = false;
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
    destination(host, $(".collection", host).dataset.dir);
  }
  document.addEventListener("click", (e) => {
    const host = e.target.closest(".organizer");
    const b = e.target.closest("button");
    if (!host || !b) return;
    switch (b.dataset.act) {
      case "cancelFolder":
        finishFolder(host);
        break;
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
    if (b.getAttribute("aria-checked") === "false") pick(b);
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
  function docMenu(app) {
    const id = $(".panel-content [data-doc]", app).dataset.doc;
    const { path } = dataFor(app).docs.find((d) => d.id === id);
    return `<form class="doc-move line" data-id="${esc(id)}">
      <label class="stack fill">移动或改名
        <input class="input" value="${esc(path)}" spellcheck="false" required>
      </label>
      <button type="submit" class="btn" disabled>保存</button>
    </form><small class="alert" role="alert" hidden></small>
    ${btn("删除资料", "deleteDoc", "trash", "destructive")}`;
  }
  function renameTo(form) {
    const name = normalize($("input", form).value);
    const path = entry(form).path;
    return !basename(name) || basename(name).includes(".") ? name : name + path.slice(path.lastIndexOf("."));
  }
  document.addEventListener("input", (e) => {
    const form = e.target.closest(".doc-move");
    if (!form) return;
    const name = renameTo(form);
    $("button", form).disabled = !name || name === entry(form).path;
    form.nextElementSibling.hidden = true;
    e.target.removeAttribute("aria-invalid");
  });
  document.addEventListener("submit", (e) => {
    const form = e.target;
    if (!form.matches(".doc-move")) return;
    e.preventDefault();
    const path = renameTo(form);
    const app = form.closest(".desktop");
    if (!valid(path) || !applyPaths(dataFor(app).docs, new Map([[entry(form), path]]))) {
      const error = form.nextElementSibling;
      error.textContent = valid(path) ? "目标位置有同名资料，请修改名称。" : "请输入有效的相对路径，例如「设计/尺寸说明.md」。";
      error.hidden = false;
      $("input", form).setAttribute("aria-invalid", "true");
      $("input", form).focus();
      return;
    }
    const title = $(".panel-content [data-doc] h2", app);
    title.textContent = path;
    Q.dismiss(app);
    Q.feedback(app, "已更新", $(".doc-actions", app));
  });
  Object.assign(Q, { organizer, library, docMenu, parentFolder: parent, basename });
})();
