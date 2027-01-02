(() => {
  const { $, i, tool, chat, composer, members, tabs, board, pin } = Q;
  const groups = [
    ["Quattro", ""],
    ["海报与插画", "3"],
    ["桌面自动化", "@"],
    ["设计资料", ""],
    ["周末读书会", ""],
    ["轻舟工作室", "12"],
  ];
  // The fixture's initial positions stand in for immutable group ids.
  const groupIcon = (name) => {
    const id = groups.findIndex(([key]) => name === key);
    return `<span class="group-icon">${QGroupMarks.svg(id < 0 ? name : id)}</span>`;
  };
  function refreshGroupNames(app) {
    for (const row of Q.all(".rail .group-row", app)) {
      const name = app.groupPrefs.get(row.dataset.group)?.name;
      if (!name) continue;
      const badge = $(".pill", row)?.textContent;
      const here = row.dataset.group === app.groupKey;
      $(".clip", row).textContent = name;
      row.setAttribute("aria-description", name);
      row.setAttribute("aria-label", name + (!here && badge ? " · " + badge : ""));
      if (here) $(".group-head h2", app).title = $(".group-head h2", app).textContent = name;
    }
  }
  function groupRow([name, badge], selected = false) {
    const decision = badge?.includes("决定");
    const attention = decision || badge === "@";
    return `<button class="group-row nav-row ${selected ? "selected" : ""}" ${selected ? 'aria-current="true"' : ""} data-act="group" data-group="${name}" ${Q.tip(name)} aria-label="${Q.esc(name)}${!selected && badge ? " · " + badge : ""}">
      ${groupIcon(name)}
      <span class="wide clip fill">${name}</span>
      ${badge ? `<span class="pill${attention ? " need" : ""}">${decision ? i("beacon", "inline") : ""}${badge}</span>` : ""}
    </button>`;
  }
  const hostLabel = (offline) =>
    `${i("link", "inline")}<span class="clip">工作室的 MacBook</span>${offline ? '<span class="away-state">离线</span>' : ""}`;
  function machine(rows, active, waiting, connection) {
    const remote = Boolean(connection);
    const heading = remote
      ? '<span class="machine-copy wide"><span class="machine-status"></span><span class="machine-name clip">工作室的 MacBook</span></span>'
      : '<span class="machine-name wide">本机</span>';
    return `<div class="machine${remote ? " host-label" : ""}" data-connection="${connection || "local"}">
      <div class="machine-bar"><div class="machine-toggle">${heading}</div>
        ${remote ? "" : tool("plus", "新建项目", "new", "mini machine-add wide")}</div>
      <div class="machine-groups">${rows.map((g) => {
        const pending = g === groups[0] && waiting && active !== g[0];
        return groupRow(pending ? [g[0], waiting > 1 ? `决定 ${waiting}` : "决定"] : g, g[0] === active);
      }).join("")}
      ${remote ? "" : `<button class="nav-row compact-only machine-add-compact" data-act="new" aria-label="新建项目" ${Q.tip("新建项目")}>${i("plus", "row")}</button>`}
      </div></div>`;
  }
  const rail = (active, empty, offline, waiting) => `<aside class="rail stack">
    <button class="search search-trigger nav-row" data-act="palette" aria-label="搜索" aria-keyshortcuts="${Q.modifier}+K">${i("search", "control")}<span class="wide fill">搜索</span><span class="wide search-keys">${Q.modifier === "Meta" ? "⌘" : "Ctrl"} K</span></button>
    <button class="inbox nav-row${waiting ? " has-pending" : ""}" data-act="decision" aria-label="待我决定">
      ${i("inbox", "control")}<span class="wide fill">待我决定</span>
      ${waiting ? `<span class="counter pending">${waiting}</span>` : ""}
    </button>
    <div class="rail-content machine-list">
      ${machine(empty ? [] : groups.slice(0, 4), active, waiting)}
      ${empty ? "" : machine(groups.slice(4), active, waiting, offline ? "offline" : "connected")}
    </div>
    <div class="rail-foot"><button class="nav-row rail-util" data-act="remote" aria-label="远程控制">${i("remote")}<span class="wide">远程控制</span></button>
    <div class="user-row"><span class="user-id wide">${Q.av("you", 20)}我</span>${tool("theme", "切换主题", "theme", "mini wide")}${tool("dial", "设置", "settings", "mini")}</div></div></aside>`;
  const chrome = (page) => `<div class="chrome titlebar"><div class="brand"><span class="brand-mark wide">${QLogo.mark({ size: 20 })}${QWordmark.wordmark({ height: 9 })}</span>${tool("sidebar", "切换项目列表", "rail", "mini rail-toggle")}</div><span class="fill"></span>
    ${page === "reconnecting" ? `<div class="connection-status line" role="status">${i("link", "row")}<span class="clip">正在重连…</span></div>` : ""}
    ${page === "update" ? '<button class="release-note line" data-act="previewUpdate" title="预览更新和重启"><span class="update-dot"></span>新版本 0.1.21</button>' : ""}
    <div class="windows">${["min", "max", "close"].map((key, j) => tool("win-" + key, ["最小化", "最大化", "关闭"][j], "window", "ib")).join("")}</div></div>`;
  const pages = {
    ...Q.conversationPages,
    chat: "工作中的对话",
    ...Q.findPages,
    ...Q.mediaPages,
    activity: "任务引用与项目动态",
    relay: "来自其他项目的消息",
    story: "连续演示",
    expanded: "展开成员",
    idleMember: "展开成员 · 空闲",
    waitingMember: "展开成员 · 等待",
    expandedNine: "展开成员 · 9 人",
    thinking: "展开成员 · 思考",
    started: "展开成员 · 刚刚开始",
    liveCounts: "成员列表 · 常显步数与用量",
    member: "成员详情",
    memberError: "成员 · 上一轮出错",
    memberStopped: "成员 · 已停止",
    board: "任务看板",
    emptyBoard: "任务看板 · 暂无任务",
    historyBoard: "任务看板 · 长列表",
    task: "任务详情",
    decision: "待你决定",
    decisionQueue: "待你决定 · 多条",
    answered: "已经答复",
    mention: "提及成员",
    attached: "附件草稿",
    path: "粘贴文件路径",
    changes: "改动",
    changesClean: "改动 · 已全部提交",
    diff: "查看差异",
    files: "文件",
    preview: "远程文件预览",
    library: "知识 · 文件夹",
    libraryFlat: "知识 · 两份文档",
    libraryEmpty: "知识 · 暂无资料",
    libraryText: "知识 · 阅读文档",
    organize: "整理知识",
    pair: "连接其他电脑",
    finish: "最后一项任务",
    libraryDoc: "资料详情",
    group: "项目设置",
    groupRemote: "项目设置 · 远程电脑",
    settings: "应用设置",
    update: "有新版本",
    remote: "远程控制",
    palette: "搜索",
    recruit: "添加成员",
    new: "新建项目",
    empty: "首次使用",
    loading: "读取项目列表",
    bootFailed: "后台启动失败",
    reconnecting: "后台重连中",
    offline: "已配对电脑离线",
    operationError: "操作失败提示",
    collapsed: "收起侧栏",
  };
  function panelContent(page, id, finished, library) {
    if (page === "videoFile") return Q.browser();
    if (page === "emptyBoard")
      return `<div class="listing">${Q.paneState("暂无任务")}</div>`;
    if (page === "finish") return board(true, Q.lastSet());
    if (page === "historyBoard") return board(true, finished, true);
    if (page === "task") return Q.taskDetail(id, finished);
    return Q.content(page, id, library) || board(page === "board", finished);
  }
  const panelKey = (page) =>
    page === "videoFile" ? "files" :
    ({ libraryFlat: "library", libraryEmpty: "library", libraryText: "library", groupRemote: "group", organize: "library", operationError: "library", diff: "changes", changesClean: "changes", preview: "files", libraryDoc: "library" })[page] ||
    (["changes", "graph", "files", "library", "group"].includes(page) ? page : "board");
  const wide = (key) => ["preview", "diff", "libraryDoc", "libraryText", "organize"].includes(key);
  function panel(page, library) {
    const content = page === "libraryText" ? panelContent("libraryDoc", "协作约定.md")
      : library ? panelContent("library", undefined, undefined, library)
      : panelContent(page === "operationError" ? "library" : page);
    return `<aside class="side-dock"><div class="panel" ${page === "collapsed" ? "inert" : ""}>
      <div class="team-surface">${members(page)}</div>
      <div class="work-list">${tabs(panelKey(page))}
      <div class="panel-content">${content}</div></div></div></aside>`;
  }
  const pageName = (key) => (Object.hasOwn(pages, key) ? key : "chat");
  function shell(key, group, inbox, library) {
    const page = pageName(key),
      empty = ["empty", "loading", "bootFailed"].includes(page),
      offline = page === "offline";
    group ??= offline || page === "preview" || page === "groupRemote" ? groups[5][0] : groups[0][0];
    const remote = groups.slice(4).some((g) => g[0] === group);
    const waiting = inbox ? (inbox.page === "decisionQueue" ? 2 : 1) - inbox.answers.size : 0;
    const head = `<header class="group-head"><div class="heading-in">
      <h2 class="clip" title="${Q.esc(group)}">${Q.esc(group)}</h2>
      ${remote ? `<span class="line meta host-label" role="status">${hostLabel(offline)}</span>` : ""}
      ${Q.folderActions(remote)}
      <span class="fill"></span>${page === "decision" || page === "decisionQueue" ? pin() : ""}
      ${Q.findTrigger()}
    </div></header>`;
    const body = empty
      ? Q.empty(page)
      : `<div class="conversation">${Object.hasOwn(Q.findPages, page) ? Q.findHistory() : chat(page, group, inbox?.answers)}<div class="dock">${composer(page)}</div></div>`;
    return `<div class="desktop has-caption ${page === "reconnecting" ? "reconnecting" : ""} ${wide(page) ? "wide" : ""} ${page === "collapsed" ? "collapsed no-panel" : ""}" data-page="${page}" ${offline && remote ? "data-away" : ""}>
      ${chrome(page)}${empty ? "" : tool("panel", "切换侧栏", "panel", "ib dock-toggle panel-toggle")}
      <div class="canvas columns ${empty ? "single" : ""}">
        ${rail(group, empty, offline, waiting)}
        <div class="main-card plane${empty ? " blank-card" : " chat-pane"}">
          ${empty ? "" : head}<section class="main-body">${body}</section>
        </div>
        ${empty ? "" : panel(page, library)}
      </div>
    </div>`;
  }
  function mount(container, key, group, name) {
    const previous = $(".group-row.selected", container)?.getBoundingClientRect();
    const old = $(".desktop", container);
    old?.clearFind?.();
    if (Object.hasOwn(Q.conversationPages, key)) return Q.mountConversation(container, key);
    const forgotten = group && old?.hasAttribute("data-forgotten");
    const error = group && old && $(".failure", old);
    const draft = $(".composer textarea", container);
    if (group && old && draft) {
      container.drafts ??= new Map();
      container.drafts.set(old.groupKey, draft.value);
    }
    // Changing groups doesn't reconnect the computer that owns a remote group.
    if (key === "chat" && group && ["offline", "reconnecting", "update"].includes(old?.dataset.page)) key = old.dataset.page;
    const inbox = group ? old?.inbox : ["decision", "decisionQueue"].includes(key) ? { page: key, answers: new Map() } : null;
    if (key === "chat" && group === groups[0][0] && inbox) key = inbox.page;
    let library;
    if (key === "libraryFlat" || key === "libraryEmpty") {
      library = Q.library();
      library.docs = key === "libraryEmpty" ? [] : library.docs.filter((d) => ["协作约定.md", "尺寸说明.md"].includes(d.id));
      for (const item of library.docs) item.path = item.id;
    }
    container.innerHTML = shell(key, group, inbox, library);
    const app = $(".desktop", container),
      history = $(".history", app);
    app.classList.toggle("compact", old?.classList.contains("compact") ?? app.clientWidth <= 965);
    if (library) app.library = library;
    app.inbox = inbox;
    app.groupKey = $(".group-row.selected", app)?.dataset.group;
    app.groupPrefs = group && old ? old.groupPrefs : new Map();
    refreshGroupNames(app);
    Q.bindGroup(app);
    if (forgotten) app.setAttribute("data-forgotten", "");
    if (error) app.append(error);
    if (key === "finish") app.finishedTasks = Q.lastSet();
    if (key === "operationError") Q.failure(app, "知识库文件上限为 64 MiB。请缩小文件后再试。");
    if (key === "reconnecting") Q.iconMotion($(".connection-status svg", app), true);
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
        app.updateLatest?.();
      });
      const observer = new ResizeObserver(() => {
        if (!history.isConnected) {
          observer.disconnect();
          return;
        }
        if (follow) history.scrollTop = history.scrollHeight;
        app.checkPin?.();
        app.updateLatest?.();
      });
      observer.observe(history);
      observer.observe($(".stream", history));
      Q.bindFind(app, key);
      follow = history.scrollHeight - history.clientHeight - history.scrollTop < 4;
    }
    const fades = new ResizeObserver(() => {
      if (!app.isConnected) return fades.disconnect();
      for (const list of Q.all(".panel-content", app)) setEdges(list);
    });
    function setEdges(list) {
      list.classList.toggle("scrolled", list.scrollTop > 1);
      list.classList.toggle("more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
    }
    for (const list of Q.all(".panel-content", app)) {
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
    Q.bindDecisions(app);
    if (key === "chat") Q.enter(app, previous);
    if (key === "story") Q.story(app);
    const openMember = $(".member.open", app);
    if (openMember) Q.fitMember(openMember);
    if (key === "task") Q.related(app);
    if (["member", "memberError", "memberStopped"].includes(key)) Q.modal(app, "member", { name: name || "mira", status: key });
    if (["new", "settings", "pair", "remote", "palette", "recruit"].includes(key)) Q.modal(app, key);
    if (Object.hasOwn(Q.mediaPages, key)) Q.bindMedia(app, key);
    return app;
  }
  Object.assign(Q, { groups, groupIcon, groupRow, refreshGroupNames, pages, panelContent, panelKey, pageName, wide, mount });
})();
