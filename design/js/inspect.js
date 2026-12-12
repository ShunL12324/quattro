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
    brand: ["四季布偶.svg"],
  };
  function folder(path = "quattro") {
    const keys = path.split("/");
    const items = tree[keys.at(-1)];
    const crumb = (k, j) => btn(k, "folderIn", "", "ghost mini", `data-path="${keys.slice(0, j + 1).join("/")}"`);
    const menu =
      keys.length > 2
        ? `<details class="ancestors"><summary class="center" aria-label="上级文件夹">${i("more")}</summary><div class="stack">${keys
            .slice(1, -1)
            .map((k, j) => crumb(k, j + 1))
            .join("")}</div></details>`
        : "";
    const rows = items
      .map((k) => {
        const isDir = Object.hasOwn(tree, k);
        return `<button class="file line" data-id="${k}" data-path="${path}/${k}" data-act="${isDir ? "folderIn" : k.startsWith("library.") || k.endsWith("tsx") ? "diff" : "preview"}">
     ${i(isDir ? "folder" : k.endsWith("svg") ? "image" : "file")}<span class="clip fill">${k}</span>${isDir ? i("chevron-right", 14) : ""}</button>`;
      })
      .join("");
    return `<div class="path-line line">${crumb(keys[0], 0)}${menu}${keys.length > 1 ? i("chevron-right", 13) + crumb(keys.at(-1), keys.length - 1) : ""}</div>
    <div class="file-items stack">${rows || "<small>空文件夹</small>"}</div>`;
  }
  function browser() {
    return `<div class="browser stack" data-path="quattro"><div class="spread section-title"><b>工作目录</b><small><span class="quantity">5</span> 项</small></div><div class="folder-view">${folder()}</div></div>`;
  }
  function navigate(b) {
    const host = b.closest(".browser");
    const path = b.dataset.path;
    if (path === host.dataset.path) return;
    const direction = path.length > host.dataset.path.length ? 1 : -1;
    host.dataset.path = path;
    const dest = $(".folder-view", host);
    const prev = $(".path-line", dest);
    const current = prev.getBoundingClientRect();
    dest.innerHTML = folder(path);
    const bar = $(".path-line", dest);
    const keys = path.split("/");
    roll($(".quantity", host), tree[keys.at(-1)].length);
    animate(bar, [{ width: current.width + "px" }, { width: bar.offsetWidth + "px" }], "step", "ease");
    if (keys.length > 1) arrive(bar.lastElementChild, 12 * direction, 0);
    Q.cascade(all(".file-items > *", host), 55);
    host.closest(".panel-content")?.refreshEdges?.();
  }
  function diff(id, pair) {
    const [old, next] = pair || ["setCurrent(versions[0]);", "if (versions.length) {\n  setCurrent(versions[0]);\n}"];
    const controls = seg(
      [
        ["compare", "差异"],
        ["before", "修改前"],
        ["after", "修改后"],
      ],
      "compare",
      "codeTab",
    );
    return `<div class="detail stack snippet">
    <div class="spread">${btn("改动", "back", "reply", "mini ghost")}${btn("复制", "copySample", "copy", "mini ghost")}</div>
    <h2>${esc(pair ? id : "LibraryTab.tsx")}</h2>
    ${controls}
    <div class="spread"><small class="line"><span class="lines">${next.split("\n").length + (old ? 1 : 0)}</span> 行</small>
    ${old ? btn("分栏", "split", "panel", "mini ghost", 'aria-pressed="false"') : ""}</div>
    <pre><span class="removed alert" ${old ? "" : "hidden"}>${esc(old)}</span><span class="added ok">${esc(next)}</span></pre></div>`;
  }
  function codeTab(b) {
    const host = b.closest(".snippet");
    const mode = b.dataset.key;
    const split = $("[data-act=split]", host);
    if (split) split.hidden = mode !== "compare";
    Q.select(b);
    const pre = $("pre", host);
    const old = $(".removed", host),
      next = $(".added", host);
    Q.morph(pre, () => {
      pre.classList.toggle("single", mode !== "compare");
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
      b.setAttribute("aria-pressed", split);
      b.innerHTML = i("panel", 14) + (split ? "合并" : "分栏");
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
      case "pauseGroup": {
        const paused = b.getAttribute("aria-checked") !== "true";
        b.setAttribute("aria-checked", paused);
        const row = b.closest(".row-setting");
        const label = row.firstElementChild;
        Q.morph(row, () => {
          label.innerHTML = paused
            ? `<span class="line">${i("pause")}已暂停</span><small>关闭开关即可恢复</small>`
            : "暂停成员<br><small>暂停期间不再叫醒成员</small>";
        });
        arrive(label, 0, 5);
        const app = b.closest(".desktop");
        if (app) {
          const state = $(".team-list .section-title .fill", app);
          state.textContent = paused ? "已暂停" : "2 人工作中";
          arrive(state, 0, 4);
          app.classList.toggle("paused", paused);
        }
        break;
      }
      default:
        return;
    }
    e.stopImmediatePropagation();
  });
  Object.assign(Q, { browser, diff, usageChart });
})();
