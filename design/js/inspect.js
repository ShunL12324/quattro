/* Linked views for the file browser, code changes and member usage. */
(() => {
  const { $, all, btn, tool, i, arrive, esc } = Q;
  const tree = {
    quattro: ["apps", "crates", "design", "Cargo.toml", "README.md"],
    apps: ["gui"],
    gui: ["src"],
    src: ["features"],
    features: ["library"],
    library: ["LibraryTab.tsx", "library.css"],
    crates: [],
    design: ["brand", "design.html"],
    brand: ["四季布偶.svg", ...Q.mediaFiles],
  };
  // The file tree: a folder opens under its row (a guide line down its contents); the path above is
  // the row last chosen, its middle folders folded into a menu when deep.
  const isDir = (k) => Object.hasOwn(tree, k);
  // a file's kind (apps/gui lib/fileKind.ts): its glyph, drawn in the kind's tone (.kind)
  const kindOf = (k) =>
    isDir(k) ? "folder" : /\.(svg|png|jpe?g)$/.test(k) ? "image" : /\.(tsx?|css|js)$/.test(k) ? "code" : /\.md$/.test(k) ? "doc" : /\.(toml|json|ya?ml)$/.test(k) ? "config" : "other";
  const glyphs = { folder: "folder", image: "image", video: "video", code: "code", doc: "book", config: "gear", other: "file" };
  const glyph = (k, open) => {
    const kind = /\.(mp4|mov)$/.test(k) ? "video" : kindOf(k);
    return `<span class="kind" data-kind="${kind}">${i(kind === "folder" && open ? "folder-open" : glyphs[kind], "row")}</span>`;
  };
  function rows(path, depth, open) {
    const items = tree[path.split("/").at(-1)];
    if (!items.length) return `<small class="file-empty tree-note" style="--depth:${depth}">空文件夹</small>`;
    return items
      .map((k) => {
        const at = `${path}/${k}`;
        const expanded = isDir(k) && open.has(at);
        const act = isDir(k) ? "folderIn" : Q.mediaFiles.includes(k) ? "previewMedia" : k.startsWith("library.") || k.endsWith("tsx") ? "diff" : "preview";
        return `<button class="file line tree-row" role="treeitem" style="--depth:${depth}" data-id="${k}" data-path="${at}" data-act="${act}" ${isDir(k) ? `aria-expanded="${expanded}"` : ""}>
     ${isDir(k) ? i("chevron-right", "inline") : '<span class="tree-gap"></span>'}${glyph(k, expanded)}<span class="clip fill">${k}</span></button>${
       expanded ? `<div class="tree-group" role="group" style="--depth:${depth}">${rows(at, depth + 1, open)}</div>` : ""
     }`;
      })
      .join("");
  }
  function folder(path = "quattro", open = new Set()) {
    const keys = path.split("/");
    const crumb = (k, j) => btn(k, "folderIn", "", "ghost mini", `data-crumb data-path="${keys.slice(0, j + 1).join("/")}"`);
    const menu =
      keys.length > 2
        ? `<details class="ancestors"><summary class="center" aria-label="上级文件夹">${i("more")}</summary><div class="stack">${keys
            .slice(1, -1)
            .map((k, j) => crumb(k, j + 1))
            .join("")}</div></details>`
        : "";
    return `<div class="folder-head spread"><div class="path-line line" aria-label="当前位置">${crumb(keys[0], 0)}${menu}${keys.length > 1 ? i("chevron-right", "inline") + crumb(keys.at(-1), keys.length - 1) : ""}</div></div>
    <div class="file-items file-tree stack" role="tree" aria-label="项目文件">${rows("quattro", 0, open)}</div>`;
  }
  const opened = new WeakMap();
  function browser() {
    return `<div class="browser stack" data-path="quattro"><div class="folder-view">${folder()}</div></div>`;
  }
  function navigate(b) {
    const host = b.closest(".browser");
    const path = b.dataset.path;
    const open = opened.get(host) ?? new Set();
    opened.set(host, open);
    // a part of the path opens that folder and those above it; a folder row opens or closes
    if (b.hasAttribute("data-crumb")) for (let p = path; p.includes("/"); p = p.slice(0, p.lastIndexOf("/"))) open.add(p);
    else if (open.has(path)) open.delete(path);
    else open.add(path);
    host.dataset.path = path;
    const dest = $(".folder-view", host);
    dest.innerHTML = folder(path, open);
    const row = $(`.tree-row[data-path="${CSS.escape(path)}"]`, dest);
    row?.setAttribute("aria-current", "true");
    if (open.has(path) && row?.nextElementSibling?.matches(".tree-group")) arrive(row.nextElementSibling, 0, -4);
    host.closest(".pane")?.refreshEdges?.();
  }
  // A change as the app's DiffReader draws it (apps/gui features/changes Diff.tsx): numbered lines,
  // − for a removed one and + for an added one; the views are in the page's menu there.
  function diff(id, pair) {
    const [old, next] = pair || ["setCurrent(versions[0]);", "if (versions.length) {\n  setCurrent(versions[0]);\n}"];
    const removed = old ? old.split("\n") : [];
    const added = next.split("\n");
    const line = (cls, num, sign, text) =>
      `<div class="diff-line ${cls}"><span>${num}</span><i>${sign}</i><pre>${esc(text || " ")}</pre></div>`;
    const counts = `<span class="change-counts"><small class="chg-add">+${added.length}</small>${
      removed.length ? `<small class="chg-del">−${removed.length}</small>` : ""}</span>`;
    return `<div class="detail stack diff-reader">
    <div class="spread">${btn("改动", "back", "reply", "mini ghost back")}${btn("复制", "copySample", "copy", "mini ghost")}</div>
    <h2>${esc(pair ? id : "LibraryTab.tsx")} ${counts}</h2>
    <div class="diff-view"><div class="diff-scroll"><div class="diff-lines">
      ${removed.map((t, j) => line("del", 12 + j, "−", t)).join("")}${added.map((t, j) => line("ins", 12 + j, "+", t)).join("")}
    </div></div></div></div>`;
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    switch (b.dataset.act) {
      case "folderIn":
        navigate(b);
        break;
      case "docVersions": {
        const list = $(".doc-versions", b.closest(".doc-reader"));
        list.hidden = !list.hidden;
        b.setAttribute("aria-expanded", String(!list.hidden));
        if (!list.hidden) arrive(list, 0, -4);
        break;
      }
      default:
        return;
    }
    e.stopImmediatePropagation();
  });
  Object.assign(Q, { browser, diff });
})();
