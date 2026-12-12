// 03 · Primitives: colour (both themes side by side), type and numerals, space, shape,
// control heights, elevation, opacity, layers, springs. All values live in css/tokens.css.
Q.section("primitives", (el) => {
  const COLORS = [
    ["表面", [["--surface-frame", "Frame", "窗框、标题栏、群栏"], ["--surface-canvas", "Canvas", "对话"], ["--surface-panel", "Panel", "侧栏"], ["--surface-raised", "Raised", "卡片、工作中的行、选中、按钮"], ["--surface-hover", "Hover", "悬停"], ["--surface-overlay", "Overlay", "菜单、对话框"], ["--surface-sunken", "Sunken", "输入框、轨道、空阶段"], ["--surface-inset", "Inset", "卡片里的凹槽：选项、子任务"]]],
    ["墨色与线", [["--text-1", "Ink 1", "名字、标题"], ["--text-body", "Body", "长段正文"], ["--text-2", "Ink 2", "次要、数字"], ["--text-3", "Ink 3", "元信息、单位"], ["--text-4", "Ink 4", "占位、时间、编号"], ["--line-faint", "Line faint", "分区"], ["--line", "Line", "描边"], ["--line-strong", "Line strong", "聚焦、强调描边"]]],
    ["信号", [["--signal", "Amber", "只表示“在等你”"], ["--signal-soft", "Amber soft", "等你决定的胶囊底"], ["--danger", "Red", "失败、受阻"], ["--ok", "Green", "完成的勾"]]],
  ];
  const sw = ([v, n, use]) => `<div class="swatch"><div class="chip-c" style="background:var(${v})"></div><div class="info"><div>${n}</div><div class="mono" data-var="${v}">${v}</div><div class="t3" style="margin-top:3px">${use}</div></div></div>`;
  const TYPE = [
    ["2xl · 22 / 30 · 600", `<span style="font-size:22px;line-height:30px;font-weight:600">群设置 · 远程控制</span>`],
    ["xl · 18 / 26 · 600", `<span style="font-size:18px;line-height:26px;font-weight:600">从另一台电脑使用群</span>`],
    ["lg · 16 / 24 · 600", `<span style="font-size:16px;font-weight:600">成员 · 进行中</span>`],
    ["body · 15 / 25", `<span style="font-size:15px;line-height:25px;color:var(--text-body)">内存泄漏基本查清：不是 Codex 沙盒，是 Windows 这个版本的内核问题。</span>`],
    ["md · 14 / 22 · 500–600", `<span style="font-size:14px"><b style="font-weight:600">mira</b> · 资料库页签：浏览、编辑、恢复旧版本</span>`],
    ["sm · 13 / 20", `<span style="font-size:13px;color:var(--text-3)">编辑 <span style="color:var(--text-2)">LibraryTab.tsx</span> · 桌面端前端与 Tauri 外壳</span>`],
    ["xs · 12 / 18", `<span class="mxs"><span class="mx"><b>118</b>步</span><span class="mx"><b>1.31M</b>token</span><span class="mx"><b>42:16</b></span></span>`],
    ["mono · 12–13", `<span style="font-family:var(--font-mono);font-size:12.5px;color:var(--text-2)">cargo test -p quattro wake</span>`],
  ];
  el.innerHTML = `<div class="sec-head"><span class="label num"><i>03</i>原语</span><div><h2>设计原语</h2>
    <p>全部在 <span class="mono">css/tokens.css</span>。<b>冷中性灰</b>：色相 220、饱和度不到 1.5%，看起来是灰，不是蓝；相邻的面只靠明度区分，没有渐变、没有发光、没有凸起。阴影只给真正浮起来的菜单和对话框。左深右浅同一组变量。</p></div></div>
    ${COLORS.map(([t, list]) => `<div class="sub"><h3>${t}</h3></div><div class="duo"><div data-theme="graphite"><div class="grid g4">${list.map(sw).join("")}</div></div><div data-theme="paper"><div class="grid g4">${list.map(sw).join("")}</div></div></div>`).join("")}
    <p class="note" style="margin-top:12px">对比度（在 canvas 上）：Ink 3 深色 6.6 : 1、浅色 6.3 : 1；Ink 4 只给占位和时间这类可以不读的字。琥珀只出现在四个地方：群行的数字、群头“N 件待你决定”、成员行“等你决定”、决定卡的标签与描边。</p>

    <div class="sub"><h3>字体与数字</h3><span class="label">Instrument Sans + 系统中文黑体 · 等宽只给代码</span></div>
    <div class="duo"><div data-theme="graphite">${TYPE.map(([k, v]) => `<div class="type-row" style="grid-template-columns:150px 1fr;padding:10px 0"><span class="label">${k}</span>${v}</div>`).join("")}</div>
      <div data-theme="paper">${TYPE.map(([k, v]) => `<div class="type-row" style="grid-template-columns:150px 1fr;padding:10px 0"><span class="label">${k}</span>${v}</div>`).join("")}</div></div>
    <p class="note" style="margin-top:12px"><b>数字规则</b>：所有数字等宽（tabular），会跳动的数字不会挤动旁边的字。数字用 Ink 2 中等字重，单位退一步用 Ink 3 常规字重：<b>118</b> 步。大数三位有效数字：812 · 9.4k · 41.2k · 1.31M。时长用 12:41 / 1:02:13，每秒走。<b>动词浅、宾语深</b>：“编辑 LibraryTab.tsx”。</p>

    <div class="sub"><h3>间距 · 圆角 · 高度</h3></div>
    <div class="grid g3">
      <div class="cell" id="spaceScale"></div>
      <div class="cell"><div id="radiusScale" class="row-end" style="flex-wrap:wrap"></div>
        <div style="margin-top:22px;display:inline-grid;padding:8px;border-radius:18px;background:var(--surface-raised)"><div style="padding:6px;border-radius:10px;background:var(--surface-inset)"><div style="width:150px;height:28px;border-radius:4px;background:var(--surface-hover)"></div></div></div>
        <p class="cap"><b>同心</b>：内圆角 = 外圆角 − 内缩。决定卡 18 → 内缩 8 → 选项 10；任务卡 14 → 内缩 6 → 子任务凹槽 8 → 行 6。</p></div>
      <div class="cell"><div style="display:grid;gap:10px">
        <div style="display:flex;gap:6px;align-items:center"><button class="btn">${Q.I("plus", 16)}新建群</button><div class="seg" data-seg><span class="thumb"></span><button class="on">深色</button><button>浅色</button></div><input class="input" style="width:120px" placeholder="输入…"/></div>
        <div style="display:flex;gap:6px;align-items:center"><button class="btn btn--sm">${Q.I("send", 14)}选 A</button><button class="btn btn--sm btn--ghost">${Q.I("reply", 14)}补充说明</button><span class="flag flag--needs">${Q.I("at", 12)}待你决定</span></div></div>
        <p class="cap">一行只有一个高度：工具栏和对话框 <b>32</b>，卡片和行内 <b>26</b>，单行列表（群行、空闲成员、菜单项）<b>40 / 36</b>。图标与文字在同一外框里光学居中。</p></div>
    </div>

    <div class="sub"><h3>层级 · 透明度 · 叠放</h3></div>
    <div class="grid g3">
      <div class="cell"><div style="display:grid;gap:8px">
        <div style="padding:10px 12px;border-radius:10px;background:var(--surface-canvas);box-shadow:inset 0 0 0 1px var(--line-faint);font-size:12px">0 · 平：canvas / panel</div>
        <div style="padding:10px 12px;border-radius:10px;background:var(--surface-raised);font-size:12px">1 · 抬起：raised，无阴影</div>
        <div style="padding:10px 12px;border-radius:10px;background:var(--surface-overlay);box-shadow:var(--shadow-2);font-size:12px">2 · 浮起：菜单、提示（shadow-2）</div>
        <div style="padding:10px 12px;border-radius:10px;background:var(--surface-overlay);box-shadow:var(--shadow-3);font-size:12px">3 · 对话框（shadow-3 + 遮罩）</div></div>
        <p class="cap">只有浮在别的东西上面的才有阴影，阴影带 1px 描边，深色主题里也看得清边界。</p></div>
      <div class="cell"><div style="display:grid;gap:10px;font-size:13px">
        <div style="display:flex;justify-content:space-between"><span>禁用</span><span class="mono t3">0.4</span></div><button class="btn btn--sm" disabled style="justify-self:start">选一项</button>
        <div style="display:flex;justify-content:space-between"><span>退后（已完成的子任务、旧步骤）</span><span class="mono t3">0.64</span></div><div style="opacity:.64" class="step">${Q.I("terminal", 12)}<span class="v">运行</span><span class="o code">pnpm typecheck</span></div>
        <div style="display:flex;justify-content:space-between"><span>悬停才出现</span><span class="mono t3">0 → 1</span></div></div></div>
      <div class="cell"><table class="table3"><tbody>
        <tr><td>base</td><td>0</td></tr><tr><td>sticky</td><td>10 · 日期、面板标题</td></tr><tr><td>panel</td><td>20 · 侧栏详情</td></tr><tr><td>popover</td><td>30 · 菜单、@ 选择</td></tr><tr><td>toast</td><td>40</td></tr><tr><td>dialog</td><td>50 · 设置、新建群</td></tr></tbody></table></div>
    </div>

    <div class="sub"><h3>弹簧</h3><span class="label">点击轨道播放</span></div>
    <div class="grid" style="grid-template-columns:repeat(5,minmax(0,1fr))" id="springDemos"></div>`;
}, () => {
  const { $, $$, animate, SPRING } = Q;
  const fill = () => $$("[data-var]").forEach((n) => { n.textContent = `${n.dataset.var} · ${getComputedStyle(n).getPropertyValue(n.dataset.var).trim()}`; });
  fill();
  $("#spaceScale").innerHTML = `<span class="label" style="margin-bottom:12px">space · 4px 网格</span>` + [2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 56].map((n, i) => `<div style="display:flex;align-items:center;gap:10px;margin:5px 0"><span class="mono t3" style="width:60px">space-${i + 1}</span><div class="space-bar" style="width:${n * 2}px"></div><span class="mono t4">${n}</span></div>`).join("");
  $("#radiusScale").innerHTML = [["xs", 6], ["sm", 10], ["md", 14], ["lg", 18], ["xl", 22]].map(([n, r]) => `<figure style="margin:0;display:grid;gap:8px;justify-items:center"><div style="width:52px;height:52px;border-radius:${r}px;background:var(--surface-raised)"></div><span class="mono t3">${n} · ${r}</span></figure>`).join("");
  const use = { snappy: "控件、高亮、卡片换位", follow: "跟随指针的高亮", detent: "开关、滚动数字", gentle: "高度变化、侧栏详情", pop: "头像出现、字母键、角标" };
  $("#springDemos").innerHTML = Object.entries(SPRING).filter(([k]) => use[k]).map(([k, v]) => `<div class="cell" data-spring="${k}" style="cursor:pointer"><span class="label">${k}</span><div class="spring-demo"><i></i></div><div class="cap">${v.stiffness ? `刚度 ${v.stiffness} · 阻尼 ${v.damping}` : `${v.visualDuration}s · 回弹 ${v.bounce}`}<br/>${use[k]}</div></div>`).join("");
  $$("[data-spring]").forEach((c) => { let on = false; c.onclick = () => { on = !on; const i = $(".spring-demo i", c), w = $(".spring-demo", c).clientWidth - 44; animate(i, { x: on ? w : 0 }, SPRING[c.dataset.spring]); }; });
});
