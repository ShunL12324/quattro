/* Linked views for the file browser, code changes and member usage. */
(() => {
  const { $, all, btn, tool, i, seg, roll, arrive, animate, esc } = Q;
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
    host.closest(".panel-content")?.refreshEdges?.();
  }
  function diff(id, pair) {
    const [old, next] = pair || ["setCurrent(versions[0]);", "if (versions.length) {\n  setCurrent(versions[0]);\n}"];
    const controls = seg(
      [
        ["compare", "对比"],
        ["before", "修改前"],
        ["after", "修改后"],
      ],
      "compare",
      "codeTab",
    );
    return `<div class="detail stack snippet">
    <div class="spread">${btn("改动", "back", "reply", "mini ghost back")}${btn("复制", "copySample", "copy", "mini ghost")}</div>
    <h2>${esc(pair ? id : "LibraryTab.tsx")}</h2>
    ${controls}
    <div class="spread"><small class="line"><span class="lines">${next.split("\n").length + (old ? 1 : 0)}</span> 行</small>
    ${old && next ? `<span class="line meta">并排${Q.toggle("并排", false, "split")}</span>` : ""}</div>
    <pre><span class="removed alert" ${old ? "" : "hidden"}>${esc(old)}</span><span class="added ok">${esc(next)}</span></pre></div>`;
  }
  function codeTab(b) {
    const host = b.closest(".snippet");
    const mode = b.dataset.key;
    const split = $("[data-act=split]", host);
    if (split) split.parentElement.hidden = mode !== "compare";
    Q.select(b);
    const pre = $("pre", host);
    const old = $(".removed", host),
      next = $(".added", host);
    Q.morph(pre, () => {
      pre.classList.toggle("single", mode !== "compare");
      pre.classList.toggle("split", mode === "compare" && split?.getAttribute("aria-checked") === "true");
      old.hidden = mode === "after" || !old.textContent;
      next.hidden = mode === "before";
    });
    if (old.hidden && next.hidden) pre.dataset.empty = "true";
    else delete pre.dataset.empty;
    roll($(".lines", host), (old.hidden ? 0 : 1) + (next.hidden ? 0 : next.textContent.split("\n").length));
    Q.cascade(all("pre > span:not([hidden])", host));
  }
  function splitCode(b) {
    const pre = $("pre", b.closest(".snippet"));
    const before = all("span", pre).map((s) => s.getBoundingClientRect());
    Q.morph(pre, () => {
      const split = pre.classList.toggle("split");
      b.setAttribute("aria-checked", split);
    });
    all("span", pre).forEach((s, j) => {
      const now = s.getBoundingClientRect();
      animate(
        s,
        [
          { translate: `${before[j].x - now.x}px ${before[j].y - now.y}px`, opacity: 0.4 },
          { translate: "none", opacity: 1 },
        ],
        "shift",
        "flow",
      );
    });
  }
  // A single cursor updates the path, time label, token count and step count together.
  const windows = [
    [
      "本轮",
      ["14:10", "14:12", "14:14", "14:16", "14:18", "14:20", "14:22", "14:24"],
      [0, 12, 24, 28, 55, 62, 90, 100],
    ],
    ["今天", ["08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "14:24"], [0, 8, 21, 45, 50, 51, 81, 100]],
    ["累计", ["周一", "周二", "周三", "周四", "周五", "周六", "周日", "今天"], [10, 12, 33, 47, 49, 71, 90, 100]],
  ];
  function usageChart(run) {
    const current = run?.tokens?.reduce((a, b) => a + b, 0) || 0;
    return `<section class="block stack chart" data-period="0" data-now="${current}" data-steps="${run?.steps || 0}">
   <div class="spread wrap"><h3>用量 <small>示例</small></h3>${seg(
     windows.map(([v], j) => [String(j), v]),
     "0",
     "period",
   )}</div>
   <div class="spread"><span><b class="amount">${current.toLocaleString("en-US")}</b> tokens</span><small><span class="step-total">${run.steps}</span> 步</small></div>
   <div class="plot"><svg viewBox="0 0 350 76" preserveAspectRatio="none"><path pathLength="1" class="guide-path" d="${path(0)}"/><path pathLength="1" class="live-path" d="${path(0)}"/></svg>
   <input type="range" aria-label="回看用量" min="0" max="7" value="7">
   <span class="marker"></span><output>14:24</output></div></section>`;
  }
  const path = (n) => windows[n][2].map((v, j) => `${j ? "L" : "M"}${j * 50} ${72 - v * 0.68}`).join(" ");
  function plot(host, n) {
    const slider = $("input", host);
    const pos = Number(slider.value);
    const curve = windows[n][2];
    const amount = [Number(host.dataset.now), 1200000, 8400000][n];
    const steps = [Number(host.dataset.steps), 194, 1262][n];
    const ratio = curve[pos] / 100;
    const line = $(".live-path", host);
    if (host.dataset.period !== String(n)) {
      host.dataset.period = n;
      all("path", $(".plot", host)).forEach((p) => p.setAttribute("d", path(n)));
      animate(line, [{ strokeDashoffset: "1" }, { strokeDashoffset: "0" }], "shift", "flow");
    }
    roll($(".amount", host), Math.round(amount * ratio).toLocaleString("en-US"));
    roll($(".step-total", host), Math.round(steps * ratio));
    const time = windows[n][1][pos];
    $("output", host).textContent = time;
    slider.setAttribute("aria-valuetext", time);
    host.style.setProperty("--x", (pos / 7) * 100 + "%");
    host.style.setProperty("--y", ((72 - curve[pos] * 0.68) / 76) * 100 + "%");
  }
  document.addEventListener("input", (e) => {
    if (e.target.matches(".plot input")) {
      const host = e.target.closest(".chart");
      plot(host, Number(host.dataset.period));
    }
  });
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
      case "codeTab":
        codeTab(b);
        break;
      case "split":
        splitCode(b);
        break;
      case "period":
        Q.select(b);
        plot(b.closest(".chart"), Number(b.dataset.key));
        break;
      default:
        return;
    }
    e.stopImmediatePropagation();
  });
  Object.assign(Q, { browser, diff, usageChart });
})();
