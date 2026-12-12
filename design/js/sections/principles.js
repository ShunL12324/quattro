// 01 · Principles and the information table
Q.section("principles", (el) => {
  const { track } = Q;
  const card = (n, k, title, text) => `<div class="cell"><span class="label"><i>${n}</i>${k}</span><h3 class="cell-title">${title}</h3><p class="note">${text}</p></div>`;
  const rows = [
    ["标题栏", "当前群名（小容器，不显示路径）、对话 / 看板切换、侧栏开关（搜索在群列表顶部，Ctrl/⌘K 唤出命令面板）", "与 daemon 断开超过 3 秒：标题栏下方出现横幅，可重试", "连接状态、版本号、端口"],
    ["群列表", "群名；未读时群名加粗 + 灰色计数；等你决定时琥珀计数", "无（受阻若需要你，会变成一件待你决定的事）", "有人在干活、工作目录"],
    ["对话", "消息；发给你的消息带琥珀底；任务里程碑一行事件；<b>被你叫醒的人正在回应时：“XXX 正在输入”</b>", "某成员这一轮失败：一行红色事件 + 重试；成员间接力达到上限：composer 上方提示", "每条消息的完整时间（悬停显示）、成员角色、卡片的每次细小移动"],
    ["Composer", "这条消息会叫醒谁（收件人）", "发送失败：原地标红 + 重试", "快捷键说明（只在发送按钮的悬停提示里）"],
    ["侧栏", "需要你的事项置顶；推进中的任务：标题、仪表、负责人、最新里程碑一句话、在当前阶段停留多久", "受阻任务变红并上移", "已完成（折叠成“今天完成 3”）、待开始的长尾、分支名"],
    ["任务详情", "阶段仪表、负责人、分支、进展 / 变更 / 消息三个标签", "失败的运行", "运行日志（一键进入）"],
    ["团队页", "成员、角色、引擎、此刻在做哪张卡", "出错的成员", "会话 ID、命令级活动、日志"],
    ["系统通知", "—", "窗口隐藏或正在看其他群时，收到提及你的消息", "当前可见群的消息、普通群聊消息"],
  ];
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>01</i>原则</span><div><h2>原则与信息取舍</h2>
      <p>老板关心的是<b>结果和需要自己的地方</b>，不是过程。每一块界面都按三档处理：常驻显示、只在异常时出现、收进子页面。</p></div></div>
    <div class="grid g4">
      ${card("01", "默认安静", "异常才响", "正常状态不占位置。连接、进程、循环计数这类系统状态，只有出问题时才出现，并告诉你该做什么。")}
      ${card("02", "任务优先", "看进展，不看过程", "主界面右侧只看任务走到哪一步。谁在跑什么命令，进团队页和运行日志里看。有人在回应你时，只显示“正在输入”。")}
      ${card("03", "一种信号色", "琥珀只给“需要你”", "界面单色，主按钮也是单色。琥珀色只表示一件事：有东西在等你。引擎的品牌色只出现在官方标识上。")}
      ${card("04", "图标都会动", "可交互就有动效", "每个图标都必须有自己的动效配方（用它自己的部件：指针转、盖子掀、线条描出……），不能只做静态图形。图标出现在任何可交互的东西里——按钮、链接、标签页、菜单行、列表行、分段控件——悬停或键盘聚焦时就播放；纯展示的位置保持静止。新加图标时没有配方会在开发时直接报警。")}
    </div>
    <div class="sub"><h3>信息取舍表</h3><span class="label">show · exception · drill-down</span></div>
    <table class="spec-table">
      <thead><tr><th style="width:120px">位置</th><th>常驻显示</th><th class="pill-exc">只在异常时出现</th><th class="pill-hide">收进子页面 / 不显示</th></tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>
    </table>
    <div class="sub"><h3>任务阶段模型</h3><span class="label">驱动面板、看板与详情</span></div>
    <p class="note">任务只有<b>三个阶段</b>：待开始 → 进行中 → 已完成。三个<b>旗标</b>可以叠加在任何未完成的阶段上：<b>待评审</b>（活干完了、等 lead 评审——只有需要评审的任务才挂，文档、调研、小改动直接完成）、<b>受阻</b>（红）、<b>待你决定</b>（琥珀）。成员每到一个里程碑写一句话（<span class="mono">quattro card note</span>），面板只显示最新一句。</p>
    <div class="grid g3" style="margin-top:16px">${[[0, "01 待开始", "已建卡，还没人动"], [1, "02 进行中", "负责人在自己的 worktree 里干活；交回时可挂“待评审”"], [2, "03 已完成", "已合并或已交付，worktree 已清理"]]
      .map(([s, n, d]) => `<div class="cell">${track(s)}<div class="cap"><b>${n}</b> · ${d}</div></div>`).join("")}</div>
    <div class="grid g2" style="margin-top:14px">
      <div class="cell"><div class="task-state">${track(1)}${Q.flag("review")}</div><div class="cap"><b>旗标 · 待评审</b> · 负责人按规则决定哪些任务要评审：要合并的代码、数据库/基础设施、安全相关默认要；文档、调研、小改动不要。</div></div>
      <div class="cell"><div class="task-state">${track(1)}${Q.flag("blocked")}${Q.flag("needs")}</div><div class="cap"><b>旗标 · 受阻 / 待你决定</b> · 运行失败或有人卡住；有成员 @boss 提问且你还没回。不改变阶段，可以同时出现。</div></div>
    </div>`;
});
