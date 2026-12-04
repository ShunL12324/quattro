// 03 · Primitives: surfaces, ink, signal, materials, type, space/radius/height, status, motion
Q.section("primitives", (el) => {
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>03</i>原语</span><div><h2>设计原语</h2>
      <p>全部定义在 <span class="mono">css/tokens.css</span>，两套主题共用同一组变量名。平面、柔和、偏冷：相邻的面只靠明度区分，中性灰带一点蓝，不往暖色走；圆角大而同心；阴影只给真正浮起来的菜单和对话框。</p></div></div>

    <div class="sub"><h3>表面</h3><span class="label">从窗框向内，越靠近内容越亮</span></div>
    <div class="grid g4" id="surfaceSwatches"></div>
    <div class="sub"><h3>墨色与线</h3><span class="label">最淡的可读文字在画布上约 7 : 1</span></div>
    <div class="grid g4" id="inkSwatches"></div>
    <div class="sub"><h3>信号</h3><span class="label">琥珀只给“需要你”</span></div>
    <div class="grid g4" id="signalSwatches"></div>

    <div class="sub"><h3>质感</h3><span class="label">克制到几乎看不见</span></div>
    <div class="grid g3">
      <div class="mat-swatch mat-frame"><span class="label"><i>A</i>窗框 · 1% 静态颗粒</span></div>
      <div class="cell"><span class="label"><i>B</i>日期分隔</span><div class="rule" style="margin:26px 0 8px">今天 12月5日</div><p class="cap">两侧各一条很淡的细线，中间一行安静的日期。没有刻度，没有端点。</p></div>
      <div class="cell"><span class="label"><i>C</i>区块标签</span><div style="display:flex;gap:26px;margin:26px 0 8px"><span class="label"><i>01</i>待你决定</span><span class="label"><i>02</i>推进中</span></div><p class="cap">13px 常规字重、句首大小写、正常字距；编号用更淡的同族数字。</p></div>
    </div>
    <p class="note" style="margin-top:12px">精致感不靠凸起和光，而靠<b>圆角的一致、对齐、留白和动效</b>：同心圆角、统一的控件高度、齐宽数字、柔和的弹簧。等宽字只留给代码、路径和哈希。窗框只留 1% 的静态颗粒；空白的对话保持完整留白，不铺底纹。</p>

    <div class="sub"><h3>字体</h3><span class="label">Instrument Sans · 中文用系统黑体 · 等宽只给代码</span></div>
    <div class="board-spec">
      <div class="type-row"><span class="label">Display · 64 / 300</span><span style="font-size:52px;font-weight:300;letter-spacing:-.035em;line-height:1.05">安静的界面</span></div>
      <div class="type-row"><span class="label">Page · 30 / 300</span><span style="font-size:30px;font-weight:300;letter-spacing:-.03em">群设置 · 团队</span></div>
      <div class="type-row"><span class="label">Title · 20 / 28</span><span style="font-size:20px;font-weight:600;line-height:28px">登录页 500 报错修复</span></div>
      <div class="type-row"><span class="label">Body · 15 / 24</span><span>be 定位到原因：session 过期后没有刷新 token，修复在 <code class="c">q/12-login-fix</code> 上。</span></div>
      <div class="type-row"><span class="label">Meta · 12 / 18</span><span class="t2 small">#12 · 14:31 · 进行中</span></div>
      <div class="type-row"><span class="label">Label · 13 / 18</span><span class="label"><i>02</i>推进中</span></div>
    </div>
    <p class="note" style="margin-top:10px">发言人姓名、消息正文、输入框文字共用<b>同一条左对齐线</b>。正文 15/24，控件 14/20，标签 13/18，元信息 12/18；数字一律用齐宽数字（tnum），不换等宽字体。</p>

    <div class="sub"><h3>间距、圆角、高度</h3></div>
    <div class="grid g3">
      <div class="cell" id="spaceScale"></div>
      <div class="cell"><div id="radiusScale" class="row-end" style="flex-wrap:wrap"></div><p class="cap">嵌套圆角同心：内圆角 = 外圆角 − 内缩。分段控件 10 包住 7 的滑块（内缩 3）；收件人胶囊 9 包住 6 圆角的头像（内缩 3）。</p></div>
      <div class="cell"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn"><span data-i="dial" data-size="16"></span>配置</button><span class="chip"><span data-eng="codex" data-size="13"></span>Codex · gpt-6.2</span><div class="seg" data-seg><span class="thumb"></span><button class="on">对话</button><button>看板</button></div></div><p class="cap"><b>同一行的控件外高统一 32px</b>（卡片内 26px），分段控件也是 32px（含内边距）。16px 图标与文字在同一外框内光学居中。</p></div>
    </div>

    <div class="sub"><h3>状态</h3><span class="label">平面：实心、空心、呼吸点、胶囊</span></div>
    <div class="grid g2">
      <div class="cell"><div class="av-row" id="statusRow"></div><p class="cap"><b>在线</b> 实心点 · <b>离线</b> 空心圈 · <b>工作中</b> 名字旁一个中性小圆点，2.4s 慢呼吸，只在当前可见的列表播放 · <b>受阻</b> 与 <b>待你决定</b> 是两个可以同时出现的胶囊，图形加文字，不只靠颜色，不改变阶段。</p></div>
      <div class="cell"><div style="display:grid;gap:16px">
          <div style="display:flex;justify-content:space-between;align-items:center"><span class="note">完成时通知</span><button class="switch" data-switch="1"><span class="knob"></span></button></div>
          <div style="display:flex;justify-content:space-between;align-items:center"><span class="note">声音</span><button class="switch" data-switch="0"><span class="knob"></span></button></div></div>
        <p class="cap"><b>开关</b>：平面轨道，旋钮以 detent 弹簧移动，打开时轨道变成墨色。</p></div>
    </div>

    <div class="sub"><h3>动效原语</h3><span class="label">五种弹簧 · 点击轨道播放</span></div>
    <div class="grid" style="grid-template-columns:repeat(5,minmax(0,1fr))" id="springDemos"></div>
    <table class="spec-table" style="margin-top:20px">
      <thead><tr><th style="width:170px">细节</th><th>做法</th></tr></thead>
      <tbody>
        <tr><td>悬停</td><td>底色 90ms 渐变，不放大、不发光。</td></tr>
        <tr><td>按压</td><td>不缩放：底色加深一级、整体下沉 1px（40ms 按下，160ms 回位），像按下一个键。</td></tr>
        <tr><td>分段滑块</td><td>弹簧 360 / 38（刚度 / 阻尼，质量 1）：跟手、柔和收尾、不晃。</td></tr>
        <tr><td>阶段切换</td><td>胶囊从当前位置缩回圆点、下一个圆点长成胶囊；阶段名上移淡接。</td></tr>
        <tr><td>正在输入</td><td>100ms 淡入，小头像的眼睛看向输入框；对方的第一段回复出现时，原位接替。</td></tr>
        <tr><td>答复决定</td><td>原位显示勾和“已答复”，卡片底色 180ms 回中性，再收起。</td></tr>
        <tr><td>侧栏 / 抽屉</td><td>弹簧 240 / 31，进场位移 4px；退出 140ms。</td></tr>
        <tr><td>数字</td><td>计数像里程表一样滚动（detent 弹簧）。</td></tr>
        <tr><td>头像</td><td>平时静止；悬停眨一次眼（320ms）。</td></tr>
        <tr><td>减少动态效果</td><td>保留颜色与透明度和最终位置；呼吸点和眨眼静止。</td></tr>
      </tbody>
    </table>`;
}, () => {
  const { $, $$, animate, SPRING, tile, M, workDot, presence, flag } = Q;
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const swatches = (target, list) => ($(target).innerHTML = list.map(([v, name, use]) => `<div class="swatch"><div class="chip-c" style="background:var(${v})"></div><div class="info"><div>${name}</div><div class="mono">${v} · ${css(v)}</div><div class="t3" style="margin-top:3px">${use}</div></div></div>`).join(""));
  const render = () => {
    swatches("#surfaceSwatches", [["--surface-frame", "Frame", "窗框、标题栏、群列表"], ["--surface-canvas", "Canvas", "对话与面板"], ["--surface-raised", "Raised", "选中、按钮、气泡、卡片"], ["--surface-sunken", "Sunken", "输入框、轨道、看板列"]]);
    swatches("#inkSwatches", [["--text-1", "Ink 1", "正文、标题"], ["--text-2", "Ink 2", "次要说明、里程碑"], ["--text-3", "Ink 3", "元信息、标签（最淡的可读文字）"], ["--line", "Line", "唯一的分隔线色"]]);
    swatches("#signalSwatches", [["--signal", "Amber", "待你决定（唯一的信号色）"], ["--decision", "Decision", "决策卡底色：冷灰，不是暖色"], ["--danger", "Red", "受阻、失败"], ["--ok", "Green", "完成提示（极少用）"]]);
  };
  render();
  document.addEventListener("themechange", render);
  $("#spaceScale").innerHTML = `<span class="label" style="margin-bottom:12px">space · 4px grid</span>` + [2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 56].map((n, i) => `<div style="display:flex;align-items:center;gap:10px;margin:6px 0"><span class="mono t3" style="width:60px">space-${i + 1}</span><div class="space-bar" style="width:${n * 2}px"></div><span class="mono t4">${n}</span></div>`).join("");
  $("#radiusScale").innerHTML = [["xs", 6], ["sm", 10], ["md", 14], ["lg", 18], ["xl", 22]].map(([n, r]) => `<figure style="margin:0;display:grid;gap:8px;justify-items:center"><div class="mat-plate" style="width:52px;height:52px;border-radius:${r}px"></div><span class="mono t3">${n} · ${r}</span></figure>`).join("");
  $("#statusRow").innerHTML = `<figure><span class="who">${presence(true)}${tile(M.fe)}fe</span><figcaption>在线</figcaption></figure>
    <figure><span class="who">${presence(false)}${tile(M.rv)}rv</span><figcaption>离线</figcaption></figure>
    <figure><span class="who">${tile(M.be)}be${workDot()}</span><figcaption>工作中</figcaption></figure>
    <figure><span style="display:flex;gap:6px">${flag("blocked")}${flag("needs")}</span><figcaption>旗标 · 可共存</figcaption></figure>`;
  $("#springDemos").innerHTML = Object.entries(SPRING).map(([k, v]) => `<div class="cell" data-spring="${k}" style="cursor:pointer"><span class="label">${k}</span><div class="spring-demo"><i></i></div><div class="cap">${v.stiffness ? `stiffness ${v.stiffness} · damping ${v.damping}` : `visualDuration ${v.visualDuration} · bounce ${v.bounce}`}<br/>${{ snappy: "滑块、高亮、重排", detent: "开关、按压回弹、计数", gentle: "面板、抽屉、高度变化", pop: "胶囊、徽标、气泡", fill: "阶段推进" }[k]}</div></div>`).join("");
  $$("[data-spring]").forEach((c) => { let on = false; c.onclick = () => { on = !on; const i = $(".spring-demo i", c), w = $(".spring-demo", c).clientWidth - 44; animate(i, { x: on ? w : 0 }, SPRING[c.dataset.spring]); }; });
});
