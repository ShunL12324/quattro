// 02 · Logo and wordmark
Q.section("logo", (el) => {
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>02</i>品牌</span><div><h2>Logo 与字标</h2>
      <p>Quattro 是意大利语的“四”。你和三种引擎，正好四个声部。标志是一个 Q：三段弧是三个声部，从开口处穿出的指挥棒是你。字标 <b>QUATTRO</b> 不用字体，和标志同一套笔画、同一张网格画出来。</p></div></div>
    <div class="grid g2">
      <div class="logo-stage dark tall"><div id="construction"></div><span class="label">construction · 64 grid</span></div>
      <div class="grid">
        <div class="cell"><span class="label"><i>A</i>结构</span><p class="note">64 单位网格，圆心 (32,32)，半径 20。三段弧各 82°，两道 24° 间隙，右下 66° 开口；指挥棒沿 45° 从 r9 穿到 r28。以指挥棒为轴镜像对称。笔画 5.5，圆头。</p></div>
        <div class="cell"><span class="label"><i>B</i>含义</span><p class="note">三段弧围而不合：团队各司其职、彼此留出空间。指挥棒从中心出发、指向外面：方向由你给出。它也是负责人的徽记（图标 <span class="mono">baton</span>）。</p></div>
        <div class="cell"><span class="label"><i>C</i>颜色</span><p class="note">标准版：弧线随文字色，指挥棒琥珀。单色版：全部随文字色。声部版：三段弧用三家引擎的品牌色，只在启动画面和关于页出现。</p></div>
      </div>
    </div>

    <div class="sub"><h3>字标 QUATTRO</h3><span class="label">SVG strokes · no font</span></div>
    <p class="note">全大写、宽字距，像刻在设备铭牌上。<b>Q 就是标志本身</b>；两个 T 共用一根横梁；结尾的 O 是闭合的圆——从张开的 Q 到闭合的 O，从在途到完成。</p>
    <div class="grid g2" style="margin-top:16px">
      <div class="logo-stage dark"><button class="replay" id="wmReplay"><span data-i="retry" data-size="inline"></span>重播</button><div id="wmButt"></div><span class="label"><i>A</i>平头 · 机加工（推荐）</span></div>
      <div class="logo-stage dark"><div id="wmRound"></div><span class="label"><i>B</i>圆头 · 柔和</span></div>
      <div class="logo-stage light"><div id="wmLight"></div><span class="label"><i>C</i>浅底</span></div>
      <div class="logo-stage dark"><div id="wmSmall"></div><span class="label"><i>D</i>标题栏组合 · 9px 字高</span></div>
    </div>

    <div class="sub"><h3>标志变体</h3></div>
    <div class="grid g4">
      <div class="logo-stage dark" data-mark="signal"><span class="label">标准 · 深底</span></div>
      <div class="logo-stage light" data-mark="signal"><span class="label">标准 · 浅底</span></div>
      <div class="logo-stage dark" data-mark="voices"><span class="label">声部版</span></div>
      <div class="logo-stage signal" data-mark="mono"><span class="label">单色 · 信号底</span></div>
    </div>

    <div class="sub"><h3>应用图标</h3><span class="label">macOS 824/1024 安全区 · Windows 满版</span></div>
    <div class="grid g4">
      <div class="logo-stage mac-bg" id="iconMac"><span class="label">macOS</span></div>
      <div class="logo-stage win-bg" id="iconWin"><span class="label">Windows</span></div>
      <div class="logo-stage dark" id="iconSizes"><span class="label">64 · 32 · 20</span></div>
      <div class="logo-stage dark" id="markSizes"><span class="label">48 · 24 · 16 · 小尺寸加粗</span></div>
    </div>

    <div class="sub"><h3>动态标志</h3><span class="label">springs · 点击重播</span></div>
    <div class="grid g3">
      <div class="logo-stage dark"><button class="replay" id="assembleReplay"><span data-i="retry" data-size="inline"></span>重播</button><div id="markAssemble"></div><span class="label">assemble · 启动</span></div>
      <div class="logo-stage dark"><div data-mark="working" data-size="88"></div><span class="label">working · 加载</span></div>
      <div class="logo-stage dark"><div data-mark="beacon" data-size="88"></div><span class="label">beacon · 托盘：有事需要你</span></div>
    </div>
    <p class="note" style="margin-top:12px"><b>assemble</b>：三段弧以弹簧依次描出（间隔 90ms），指挥棒最后落位并带一次轻微回弹。<b>working</b>：三个声部轮流亮起，指挥棒不动。<b>beacon</b>：弧线退到 50%，指挥棒保持琥珀。</p>`;
}, () => {
  const { $, $$, animate, stagger } = Q;
  const { mark, construction, appIcon } = QLogo, { wordmark } = QWordmark;
  $("#construction").innerHTML = construction(340);
  const lockup = (host, opts, h = 22) => (host.innerHTML = `<div class="lockup" style="gap:${h}px">${mark({ size: h * 2.1 })}${wordmark({ height: h, ...opts })}</div>`);
  lockup($("#wmButt"), { cap: "butt" });
  lockup($("#wmRound"), { cap: "round" });
  lockup($("#wmLight"), { cap: "butt" });
  $("#wmSmall").innerHTML = `<div class="lockup" style="gap:11px">${mark({ size: 18 })}<span class="t2">${wordmark({ height: 9 })}</span></div>`;
  $("#wmReplay").onclick = () => {
    const host = $("#wmButt"), svg = $(".q-wordmark-svg", host);
    animate($$("path", $(".q-mark", host)), { pathLength: [0, 1] }, { delay: stagger(0.09), type: "spring", visualDuration: 0.6, bounce: 0 });
    animate($("path", svg), { pathLength: [0, 1] }, { duration: 1.1, ease: [0.65, 0, 0.35, 1], delay: 0.25 });
    animate($(".wm-baton", svg), { pathLength: [0, 1] }, { delay: 1.05, type: "spring", visualDuration: 0.4, bounce: 0.3 });
  };
  $("#iconMac").insertAdjacentHTML("afterbegin", appIcon({ size: 190, platform: "mac" }));
  $("#iconWin").insertAdjacentHTML("afterbegin", appIcon({ size: 140, platform: "win" }));
  $("#iconSizes").insertAdjacentHTML("afterbegin", `<div class="row-end">${[64, 32, 20].map((s) => appIcon({ size: s, platform: "win" })).join("")}</div>`);
  $("#markSizes").insertAdjacentHTML("afterbegin", `<div class="row-end">${[[48, 5.5], [24, 6.5], [16, 7.5]].map(([s, w]) => mark({ size: s, stroke: w })).join("")}</div>`);
  Q.assemble($("#markAssemble"), 88);
  $("#assembleReplay").onclick = () => Q.assemble($("#markAssemble"), 88);
});
