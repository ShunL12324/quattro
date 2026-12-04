// Building blocks shared by the page mockups: window, title bar, rail, canvas head,
// task rows, cards, chat, composer, task panel.
(() => {
  const { I, E, M, tile, track, odo, workDot, flag } = Q;
  const { mark } = QLogo, { wordmark } = QWordmark;

  // Title bar row: brand over the rail, then the current group in a container with the
  // chat / board switch, then (if the page has one) the side panel toggle and window controls.
  const tbGroup = (group) => !group ? "" : `<div class="tb-group"><span class="gm">${group.mark || "QU"}</span><b>${group.name}</b></div>${group.view ? `<div class="seg seg--sm" data-seg><span class="thumb"></span><button class="${group.view === "chat" ? "on" : ""}">${I("chat", 14)}对话</button><button class="${group.view === "board" ? "on" : ""}">${I("board", 14)}看板</button></div>` : ""}`;
  const titlebar = (platform, group, panel) => `${platform === "mac" ? `<div class="traffic"><i></i><i></i><i></i></div>` : ""}
    <div class="titlebar">${platform === "mac" ? "" : `<div class="brand">${mark({ size: 18 })}${wordmark({ height: 9 })}</div>`}${tbGroup(group)}
      <div class="tb-right">${panel ? `<button class="icon-btn tb-panel" data-panel-toggle title="收起 / 展开侧栏（Ctrl / ⌘ + \）">${I("panel", 16)}</button>` : ""}${platform === "mac" ? "" : `<div class="win-btns"><button>${I("win-min", 16)}</button><button>${I("win-max", 16)}</button><button class="close">${I("win-close", 16)}</button></div>`}</div>
    </div>`;

  /** A 1280px window; wrap it in .win-fit to scale it to the column. */
  Q.win = (inner, { platform = "win", height, group = { name: "quattro", view: "chat" }, panel = /shell--panel/.test(inner) } = {}) =>
    `<div class="win ${platform === "mac" ? "win--mac" : ""} mat-frame" ${height ? `style="height:${height}px"` : ""}>${titlebar(platform, group, panel)}${inner}</div>`;

  // [name, mark, unread, waiting on you]
  const GROUPS = [["quattro", "QU", 0, 1], ["cc-wechat", "CW", 3, 0], ["voiceturbo", "VT", 0, 0], ["comfy-portal", "CP", 12, 0], ["dissertation", "DI", 0, 0]];
  Q.unread = (n, needs) => (needs ? `<span class="count count--needs" title="${needs} 件待你决定">${needs}</span>` : n ? `<span class="count">${n > 99 ? "99+" : n}</span>` : "");
  Q.rail = (active = "quattro", platform = "win") => `<aside class="rail"><button class="rail-search" title="搜索群、任务，或输入命令">${I("search", 16)}<span class="grow">搜索</span><span class="kbd">${platform === "mac" ? "⌘" : "Ctrl"}</span><span class="kbd">K</span></button><div class="rail-head"><span class="label"><i>01</i>群</span><button class="icon-btn icon-btn--sm">${I("plus", 14)}</button></div>
    <div class="rail-list"><div class="rail-hl"></div>${GROUPS.map(([n, g, unread, needs]) => `<div class="rail-item ${n === active ? "on" : ""} ${unread && n !== active ? "unread" : ""}"><span class="gm">${g}</span><span class="nm">${n}</span>${Q.unread(n === active ? 0 : unread, needs)}</div>`).join("")}</div>
    <div class="rail-foot"><button class="icon-btn">${I("dial", 18)}</button><button class="icon-btn">${I("sidebar", 18)}</button></div></aside>`;

  Q.canvasHead = () => "";

  Q.needsCard = (live = false) => `<div class="needs" ${live ? 'id="askCard"' : ""}><div class="needs-q"><div class="from">${flag("needs")}<span>lead · #14 数据库迁移 · 22 分钟</span></div>旧表 <span class="mono">users_v1</span> 要保留一个版本，还是直接删？<div class="needs-rec">lead 建议：保留一个版本（回填多 20 分钟，可回滚）</div></div>
    <div class="needs-actions"><button class="btn btn--sm btn--primary" ${live ? 'id="heroReply"' : ""}>${I("reply", 14)}回复 lead</button><button class="btn btn--sm btn--ghost">查看任务</button></div></div>`;

  Q.taskRow = (t) => `<div class="task" data-id="${t.id}"><div class="task-head"><span class="task-title">${t.title}</span><span class="task-id">#${t.id}</span></div><div class="task-state">${track(t.stage)}<span class="task-flags">${(t.flags || []).map(flag).join("")}</span></div><div class="task-milestone">${t.note}</div>
    <div class="task-meta"><span class="owner">${tile(M[t.owner], "av--sm")}${t.owner}${t.working ? workDot() : ""}</span><span class="sep"></span><span class="when">${t.when}</span></div></div>`;

  Q.card = (t) => `<div class="card"><div class="task-head"><span class="task-title">${t.title}</span><span class="task-id">#${t.id}</span></div><div class="task-state">${track(t.stage)}<span class="task-flags">${(t.flags || []).map(flag).join("")}</span></div>${t.note ? `<div class="task-milestone">${t.note}</div>` : ""}
    <div class="task-meta">${t.owner ? `<span class="owner">${tile(M[t.owner], "av--sm")}${t.owner}${t.working ? workDot() : ""}</span>` : `<span class="t4">未分派</span>`}<span class="grow"></span>${t.branch ? `<span class="mono t4">${t.branch}</span>` : ""}</div></div>`;

  /** "be2 正在输入" — names of whoever is answering the boss's latest message. */
  Q.typing = (names, id = "") => `<div class="typing" ${id ? `id="${id}"` : ""}><span class="typing-avs">${[].concat(names).filter((n) => M[n]).map((n) => tile(M[n], "av--sm is-typing")).join("")}</span><span><b>${[].concat(names).join("、")}</b> 正在输入</span><span class="q4"><i></i><i></i><i></i><i></i></span></div>`;

  Q.chatBody = (live = false) => `<div class="chat">
    <div class="rule">今天 12月5日</div>
    <div class="msg msg--boss"><div class="bubble">登录页偶尔报 500，查一下；顺便把设置页按新设计稿重做。迁移脚本也该开始了。</div></div>
    <div class="msg">${tile(M.lead)}<div class="msg-main"><div class="msg-head"><span class="msg-name">lead</span><span class="msg-time">14:02</span></div><div class="msg-body">收到，拆成三张卡：<span class="taskref">${track(1, { bare: true })}#12 登录修复</span> 给 <span class="mention">@be</span>，<span class="taskref">${track(0, { bare: true })}#13 设置页</span> 给 <span class="mention">@fe</span>，<span class="taskref">${track(1, { bare: true })}#14 迁移</span> 给 <span class="mention">@be2</span>。</div></div></div>
    <div class="msg">${tile(M.be2)}<div class="msg-main"><div class="msg-head"><span class="msg-name">be2</span><span class="msg-time">14:07</span></div><div class="msg-body"><span class="mention">@lead</span> 旧表 <code>users_v1</code> 要保留一个版本还是直接删？保留会多一次回填，大约 20 分钟。</div></div></div>
    <div class="msg msg--needs" ${live ? 'id="needsMsg"' : ""}>${tile(M.lead)}<div class="msg-main"><div class="msg-head"><span class="msg-name">lead</span>${flag("needs")}<span class="msg-time">14:09</span></div><div class="msg-body"><span class="mention mention--boss">@boss</span> 这个得你定：迁移时旧表 <code>users_v1</code> 保留一个版本，还是直接删？我建议保留——多 20 分钟回填，但出问题能回滚。</div></div></div>
    <div class="event">${I("stage-review", 14)}<b>fe</b> 把 #13 设置页重做 交给评审</div>
    <div class="msg">${tile(M.be)}<div class="msg-main"><div class="msg-head"><span class="msg-name">be</span><span class="msg-time">14:31</span></div><div class="msg-body">根因是 session 过期后没刷新 token。修复和两个测试在 <code>q/12-login-fix</code>，<span class="mention">@lead</span> 请评审。</div></div></div>
    <div ${live ? 'id="streamEnd"' : ""}></div></div>`;

  Q.composerStatic = (live = false) => `<div class="composer-wrap"><div class="typing-slot" ${live ? 'id="typingSlot"' : ""}></div><div class="composer">
    <div class="reply-ctx-wrap" ${live ? 'id="heroCtx"' : ""}></div>
    <div class="composer-field" ${live ? 'id="heroField"' : ""}><span class="ghost">说你要什么。不 @ 人就交给 lead。</span></div>
    <div class="composer-foot"><button class="icon-btn" title="附件">${I("attach", 18)}</button><button class="icon-btn">${I("at", 18)}</button><span class="grow"></span><button class="send" title="发送 · Enter（Shift+Enter 换行）" ${live ? 'id="heroSend"' : ""}>${I("send", 18)}</button></div></div></div>`;

  const TASK_ROWS = [
    { id: 12, title: "登录页 500 报错修复", stage: 1, owner: "be", flags: ["review"], note: "修复已提交到 q/12-login-fix，lead 正在评审", when: "4 分钟" },
    { id: 17, title: "运行日志按事件分组", stage: 1, owner: "be", working: true, note: "正在解析 stream-json 的事件类型", when: "6 分钟" },
    { id: 14, title: "数据库迁移脚本", stage: 1, owner: "be2", flags: ["needs"], note: "等你决定是否保留 users_v1", when: "22 分钟" },
  ];
  /** Side panel: the team on top (with a tile to add someone by hand), then ONLY what
   *  waits on the boss. Progress lives on the board (title-bar switch). */
  const TEAM_ORDER = ["lead", "fe", "be", "be2", "rv"];
  Q.panel = (live = false) => `<aside class="panel"><div class="panel-head">${I("team", 16)}<h2>成员</h2><span class="panel-count">${TEAM_ORDER.length}</span></div>
    <div class="member-grid">${TEAM_ORDER.map((n) => `<div class="mg" title="${M[n].role}">${tile(M[n], "av--lg")}<span class="mg-name">${n}${n === "be" || n === "be2" ? workDot() : ""}</span></div>`).join("")}<button class="mg mg--add" title="手动添加成员（通常由 lead 按需招募）"><span class="mg-plus">${I("plus", 16)}</span><span class="mg-name">添加</span></button></div>
    <div class="panel-head panel-head--tasks">${I("at", 16)}<h2>待你决定</h2><span class="panel-count" ${live ? 'id="askCount"' : ""}>${odo(1)}</span></div>
    <div class="panel-body">
      <div ${live ? 'id="askWrap"' : ""}>${Q.needsCard(live)}</div>
      <div class="panel-quiet" ${live ? 'id="askEmpty"' : ""} style="display:none">${I("check", 14)}没有需要你决定的事</div>
    </div></aside>`;

  Q.pages = {};
})();
