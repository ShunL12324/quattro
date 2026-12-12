// 09 · Layout: window chrome, main grid, collapsed rail, sub-page layouts
Q.section("layout", (el) => {
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>09</i>布局</span><div><h2>布局</h2>
      <p>窗框是最暗的一层，群列表直接放在窗框上；对话和右侧面板是一整块嵌进去的面板（只有左上角圆角），从左到右每块亮一小级（#181818 → #1F1F1F → #252525）。顶上留一行标题栏：左边是标志，接着是当前群名（放在一个小容器里，不显示路径）和“对话 / 看板”切换，右边是侧栏开关和窗口按钮。侧栏用开关或 Ctrl / ⌘ + \ 收起、展开：这一列宽度平滑收到 0，里面的内容先淡出；收起时如果有事等你决定，开关上会出现一个琥珀计数，收起不会藏掉需要你的事。没有系统标题栏。</p></div></div>

    <div class="sub"><h3>窗体与标题栏</h3><span class="label">Windows 自绘按钮 · macOS 原生红绿灯</span></div>
    <div class="grid g2">
      <div><div class="win-fit" id="tbWin"></div><p class="note" style="margin-top:12px"><b>Windows</b>：<span class="mono">decorations: false</span> + 自绘按钮，点击区保持 46px 宽（贴靠布局挂在最大化键上），悬停时在里面浮出一块 10px 圆角的胶囊，关闭键是圆角红底；最大化按钮上覆盖 <span class="mono">tauri-plugin-snap-layout</span> 的原生热区，保留 Win11 贴靠布局；<span class="mono">shadow: true</span> 拿回圆角与阴影；背景 Mica。</p></div>
      <div><div class="win-fit" id="tbMac"></div><p class="note" style="margin-top:12px"><b>macOS</b>：<span class="mono">titleBarStyle: "Overlay"</span> + <span class="mono">hiddenTitle</span>；红绿灯用 <span class="mono">trafficLightPosition</span> 对齐到 44px 标题栏中线，左侧让出 88px；背景 <span class="mono">sidebar</span> 材质。</p></div>
    </div>

    <div class="sub"><h3>主布局</h3><span class="label">标题栏 44 · 群列表 224 · 画布弹性 · 任务面板 328</span></div>
    <div class="grid g2">
      <div class="diagram" style="grid-template-columns:120px 1fr 160px;grid-template-rows:28px 1fr">
        <div style="grid-column:1/-1">标题栏 · 只是拖拽区 + 窗口按钮</div>
        <div>群列表<br/>可折叠到 56</div>
        <div class="dz" style="grid-template-rows:34px 1fr 64px"><div class="z">群头 · 对话 / 看板</div><div class="z">对话流 ≤ 860</div><div class="z">Composer</div></div>
        <div class="dz" style="grid-template-rows:auto auto 1fr"><div class="z z--signal">需要你</div><div class="z">推进中</div><div class="z">今天完成 · 折叠</div></div>
      </div>
      <div class="note stack-notes">
        <p><b>宽度自适应</b>：≥ 1280 三栏全开；1024–1280 群列表折叠成 56px；&lt; 1024 任务面板收成标题栏右侧按钮，从右侧滑出。</p>
        <p><b>对话 / 看板</b>是同一个群的两种视图；切到看板时任务面板隐藏。</p>
        <p><b>子页面</b>（团队、设置）占据画布 + 面板的位置，左侧换成子导航；群列表不动。</p>
        <p><b>任务详情</b>从任务行以共享元素展开成 560px 的抽屉；它身后的整个窗口（群列表、对话、面板）一起均匀变暗。</p>
      </div>
    </div>

    <div class="sub"><h3>群列表折叠态</h3><span class="label">56px</span></div>
    <div class="grid g2">
      <div class="cell mat-frame" style="display:flex;gap:28px;align-items:flex-start">
        <div class="rail-mini"><div class="mini-tile on">QU${Q.unread(0, 1)}</div><div class="mini-tile">CW${Q.unread(3)}</div><div class="mini-tile">VT</div><div class="mini-tile">CP${Q.unread(12)}</div><div class="mini-tile">DI</div></div>
        <div class="note stack-notes"><p>每个群收成 32px 的字母方块，角上只放一个计数，和普通聊天软件一样：</p><p><b>灰色计数</b>：未读消息数，群名同时加粗。<br/><b style="color:var(--signal)">琥珀计数</b>：有几件事在等你决定（优先于未读）。</p><p>“有人在干活”“任务受阻”不在群列表里显示——进群就能看到，受阻需要你时会变成一件待你决定的事。</p><p>悬停显示群名提示；展开用 gentle 弹簧，文字在宽度过半后淡入。</p></div>
      </div>
    </div>

    <div class="sub"><h3>子页面布局</h3></div>
    <div class="grid g3">
      <div><div class="diagram" style="grid-template-columns:1fr 150px;height:200px"><div>整窗均匀变暗</div><div class="z z--signal">任务详情抽屉<br/>标题 + 大仪表<br/>事实<br/>进展 / 变更 / 消息</div></div><p class="annot" style="margin-top:8px">任务详情 · 抽屉</p></div>
      <div><div class="diagram" style="grid-template-columns:90px 1fr;height:200px"><div>子导航<br/>成员列表</div><div class="dz" style="grid-template-rows:60px 1fr"><div class="z">成员头部 · 配置</div><div class="z">运行记录 · 日志</div></div></div><p class="annot" style="margin-top:8px">团队 · 成员详情</p></div>
      <div><div class="diagram" style="grid-template-columns:90px 1fr;height:200px"><div>设置导航</div><div class="dz" style="grid-template-rows:auto auto auto 1fr"><div class="z">标题（细字重）</div><div class="z">设置组</div><div class="z">设置组</div><div></div></div></div><p class="annot" style="margin-top:8px">设置 · 左导航 + 分组卡片</p></div>
    </div>`;
}, () => {
  const strip = `<div class="shell" style="height:96px"><div></div><div class="canvas"></div></div>`;
  Q.$("#tbWin").innerHTML = Q.win(strip, { height: 140 });
  Q.$("#tbMac").innerHTML = Q.win(strip, { height: 140, platform: "mac" });
});
