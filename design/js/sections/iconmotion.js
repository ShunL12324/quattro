// 05 · Icon motion: every icon moves when it sits in something you can press, plays once,
// and ends exactly on its drawing. Shown live in both themes; one button plays them all.
Q.section("iconmotion", (el) => {
  const { ICONS, icon } = QIcons;
  const names = Object.keys(ICONS).filter((n) => !n.startsWith("win-"));
  const grid = () => `<div class="icon-grid" style="grid-template-columns:repeat(auto-fill,minmax(64px,1fr))">${names.map((n) => `<div class="icon-cell motion-cell" style="padding:14px 4px 10px;gap:8px" title="${n}">${icon(n, { size: 20 })}<span class="nm">${n}</span></div>`).join("")}</div>`;
  el.innerHTML = `<div class="sec-head"><span class="label num"><i>05</i>图标动效</span><div><h2>图标动效</h2>
    <p>每个图标都有自己的一个小动作，<b>由它自己的笔画完成</b>：回形针转一下、箭头往前走 2px、垃圾桶掀盖、书从斜靠到站直。指针进入或键盘聚焦时播放；持续型的动作（站直、掀盖）在悬停期间保持，离开时用弹簧回到原样。<b>最后一帧必须就是静态图标本身</b>。减少动效时只做 90ms 透明度变化。</p></div></div>
    <div class="cell" style="padding:24px"><button class="replay" id="playAllIcons">${Q.I("play", 12)}全部播放</button>
      <div class="duo"><div data-theme="graphite">${grid()}</div><div data-theme="paper">${grid()}</div></div></div>
    <table class="table3" style="margin-top:18px"><thead><tr><th>规则</th><th>做法</th></tr></thead><tbody>
      <tr><td>何时播放</td><td>图标所在的按钮、行、标签被指针进入或键盘聚焦时；纯展示的图标不动。</td></tr>
      <tr><td>两种动作</td><td>姿态（悬停期间保持：书站直、钉子按下）和手势（一次播完：@ 描一笔、勾画出来）。</td></tr>
      <tr><td>幅度</td><td>位移 ≤ 2.4px，旋转 ≤ 38°，缩放 ≤ 1.4；时长 200–360ms；弹簧 snappy / gentle / detent。</td></tr>
      <tr><td>终帧</td><td>回到画好的那一帧；可打断，从当前位置回弹，不跳。</td></tr>
      <tr><td>状态图标</td><td>阶段图标在阶段变化时播放（进行中的弧转一下、完成的勾画出来）；工作中的环绕线是全系统唯一的循环动画。</td></tr>
    </tbody></table>`;
}, () => {
  const { $, $$, wait } = Q;
  $("#playAllIcons").onclick = async () => {
    const cells = $$("#iconmotion .motion-cell svg.ic");
    const half = cells.length / 2;
    for (let i = 0; i < half; i++) {
      [cells[i], cells[i + half]].forEach((s) => { Q.iconMotion(s, true); setTimeout(() => Q.iconMotion(s, false), 520); });
      await wait(55);
    }
  };
});
