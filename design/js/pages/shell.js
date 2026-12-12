(() => {
  const { $, i, tool, brand, chat, composer, members, tabs, board, pin } = Q;
  const groups = [
    ["Quattro", "quartet", ""],
    ["海报与插画", "image", "3"],
    ["桌面自动化", "terminal", "@"],
    ["设计资料", "library", ""],
    ["周末读书会", "chat", ""],
    ["轻舟工作室", "folder", "12"],
  ];
  function groupRow([name, icon, badge], selected = false) {
    return `<button class="group-row line ${selected ? "selected" : ""}" data-act="group" title="${name}">
      <span class="group-icon">${i(icon, 20)}</span>
      <span class="clip fill">${name}</span>
      ${!selected && badge ? (badge.includes("决定") ? `<span class="pill need">${i("beacon", 14)}${badge}</span>` : `<span class="pill">${badge}</span>`) : ""}
    </button>`;
  }
  const rail = (active, empty) => `<aside class="rail stack">
    <button class="search line" data-act="palette">${i("search", 17)}<span class="fill">搜索</span><small>Ctrl K</small></button>
    <div class="rail-content fill">
      <div class="spread rail-label">群 ${tool("plus", "新建群", "new", "mini")}</div>
      ${empty ? "" : groups.map((g, j) => (j === 4 ? `<div class="line rail-label">${i("link", 14)}Shun 的 MacBook</div>` : "") + groupRow(g, g[0] === active)).join("")}
    </div>
    <div class="spread">${Q.btn("设置", "settings", "dial", "ghost")}${tool("theme", "切换主题", "theme")}</div></aside>`;
  const chrome = () => `<div class="chrome line">${brand()}<span class="fill"></span>
    ${["min", "max", "close"].map((key, j) => tool("win-" + key, ["最小化", "最大化", "关闭"][j], "window")).join("")}</div>`;
  const pages = {
    chat: "工作中的群聊",
    story: "连续演示",
    expanded: "展开成员",
    member: "成员详情",
    board: "任务看板",
    task: "任务详情",
    decision: "待你决定",
    answered: "已经答复",
    mention: "提及成员",
    attached: "附件草稿",
    path: "粘贴文件路径",
    changes: "改动",
    diff: "查看差异",
    files: "文件",
    preview: "远程文件预览",
    library: "群资料",
    organize: "整理群资料",
    pair: "连接其他电脑",
    finish: "最后一项任务",
    libraryDoc: "资料详情",
    group: "群设置",
    settings: "应用设置",
    remote: "远程控制",
    palette: "搜索",
    recruit: "添加成员",
    new: "新建群",
    empty: "首次使用",
    collapsed: "收起侧栏",
  };
  function panelContent(page, id, finished) {
    if (page === "finish") return board(true, Q.lastSet());
    if (page === "task") return Q.taskDetail(id, finished);
    return Q.content(page, id) || board(page === "board", finished);
  }
  const panelKey = (page) =>
    ({ organize: "library", diff: "changes", preview: "files", libraryDoc: "library" })[page] ||
    (["changes", "files", "library", "group"].includes(page) ? page : "board");
  const wide = (key) => ["task", "preview", "diff", "libraryDoc", "organize"].includes(key);
  function panel(page) {
    return `<aside class="panel" ${page === "collapsed" ? "inert" : ""}>
      <div class="team-surface">${members(page === "expanded")}</div>${page === "decision" ? pin() : ""}
      <div class="work-list">${tabs(panelKey(page))}
      <div class="panel-content">${panelContent(page)}</div></div></aside>`;
  }
  const pageName = (key) => (Object.hasOwn(pages, key) ? key : "chat");
  function shell(key, group = "Quattro", name = "mira") {
    const page = pageName(key),
      empty = page === "empty",
      profile = page === "member";
    const remote = page === "preview" || groups.slice(4).some((g) => g[0] === group);
    if (page === "preview") group = groups[5][0];
    const glyph = groups.find((g) => g[0] === group)?.[1] || "folder";
    const head = `<header class="group-head"><div class="heading-in line">
      <span class="group-icon">${i(glyph, 20)}</span>
      <div class="heading-copy line"><h2 class="clip">${group}</h2>${profile || remote ? "" : `<small>群聊</small>`}</div>
      ${remote ? `<span class="line meta">${i("link", 14)}Shun 的 MacBook</span>` : ""}
      <span class="fill"></span>${profile ? "" : tool("panel", "切换侧栏", "panel")}
    </div></header>`;
    return `<div class="desktop ${wide(page) ? "wide" : ""} ${page === "collapsed" ? "collapsed" : ""}" data-page="${page}">
      ${chrome()}${rail(group, empty)}<div class="canvas ${profile || empty ? "single" : ""}">
      ${empty ? "" : head}
      ${
        empty
          ? Q.empty()
          : profile
            ? Q.profile(name)
            : `<div class="conversation">
        ${chat(page, group)}<div class="dock">${composer(page)}</div>
      </div>${panel(page)}`
      }</div>
    </div>`;
  }
  function mount(container, key, group, name) {
    const previous = $(".group-row.selected", container)?.getBoundingClientRect();
    const old = $(".desktop", container);
    const draft = $(".composer textarea", container);
    if (group && old && draft) {
      container.drafts ??= new Map();
      container.drafts.set($(".group-head h2", old).textContent, draft.value);
    }
    container.innerHTML = shell(key, group, name);
    const app = $(".desktop", container),
      history = $(".history", app);
    if (key === "finish") app.finishedTasks = Q.lastSet();
    if (history) {
      if (group && container.drafts?.has(group)) {
        const box = $(".composer textarea", app);
        box.value = container.drafts.get(group);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
      history.scrollTop = history.scrollHeight;
      // Follow the latest reply across panel-width changes, unless reading history.
      let follow = true,
        previous = history.scrollTop;
      history.addEventListener("scroll", () => {
        if (history.scrollHeight - history.clientHeight - history.scrollTop < 4) follow = true;
        else if (history.scrollTop < previous) follow = false;
        previous = history.scrollTop;
      });
      const observer = new ResizeObserver(() => {
        if (!history.isConnected) {
          observer.disconnect();
          return;
        }
        if (follow) history.scrollTop = history.scrollHeight;
      });
      observer.observe(history);
      observer.observe($(".stream", history));
    }
    const fades = new ResizeObserver(() => {
      if (!app.isConnected) return fades.disconnect();
      for (const list of Q.all(".team-list,.panel-content", app)) setEdges(list);
    });
    function setEdges(list) {
      list.classList.toggle("scrolled", list.scrollTop > 1);
      list.classList.toggle("more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
    }
    for (const list of Q.all(".team-list,.panel-content", app)) {
      list.addEventListener("scroll", () => setEdges(list));
      fades.observe(list);
      let observed;
      list.refreshEdges = () => {
        if (observed) fades.unobserve(observed);
        observed = list.firstElementChild;
        if (observed) fades.observe(observed);
        setEdges(list);
      };
      list.refreshEdges();
    }
    const pin = $(".pin", app);
    if (pin) {
      const update = () => {
        const d = $(".decision", app);
        const r = d.getBoundingClientRect(),
          h = history.getBoundingClientRect();
        pin.hidden = r.top < h.bottom && r.bottom > h.top;
      };
      history.addEventListener("scroll", update);
      update();
    }
    if (key === "chat") Q.enter(app, previous);
    if (key === "story") Q.story(app);
    if (key === "expanded") Q.fitMember($(".member.open", app));
    if (["new", "settings", "pair", "remote", "palette", "recruit"].includes(key)) Q.modal(app, key);
    return app;
  }
  Object.assign(Q, { groups, groupRow, pages, panelContent, panelKey, pageName, wide, mount });
})();
