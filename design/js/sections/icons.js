// 05 · Icons
Q.section("icons", (el) => {
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>05</i>图标</span><div><h2>圆头，圆角，一处实心</h2>
      <p>24 网格，1.6 描边，<b>圆头线端、圆角转折</b>，矩形一律 3px 圆角，留足内部空间。实心元素只在有含义的地方出现：警告号下的点、终端的光标、阶段的状态。带 <span class="t1">●</span> 的图标有动效，悬停播放（弹簧）。14px 及以下描边加到 1.8。</p></div></div>
    <div class="grid" style="grid-template-columns:340px 1fr;gap:14px">
      <div class="icon-big" id="iconBig"><div class="keylines"></div><span class="label"><i>24</i>grid · 1.6 · round · round</span></div>
      <div id="iconGroups"></div>
    </div>
    <div class="sub"><h3>尺寸</h3><span class="label">14 · 16 · 18 · 20 · 24</span></div>
    <div class="cell icon-sizes" id="iconSizes"></div>`;
}, () => {
  const { $ } = Q, { icon, ICONS } = QIcons;
  const NAMES = { messaging: "消息", tasks: "任务与阶段", team: "团队", actions: "操作", system: "应用与系统", window: "窗口按钮 · 1px" };
  const groups = {};
  Object.entries(ICONS).forEach(([n, d]) => (groups[d.group] ??= []).push([n, d]));
  $("#iconGroups").innerHTML = Object.entries(groups).map(([g, list], i) => `<div class="sub" style="margin:${i ? 24 : 0}px 0 10px"><h3 style="font-size:var(--text-sm)">${NAMES[g]}</h3><span class="label">${list.length}</span></div><div class="icon-grid">${list.map(([n, d]) => `<div class="icon-cell ${d.anim ? "animated" : ""}">${icon(n, { size: 24 })}<span class="nm">${n}</span></div>`).join("")}</div>`).join("");
  $("#iconBig").insertAdjacentHTML("afterbegin", icon("dial", { size: 150 }));
  $("#iconBig svg").setAttribute("stroke-width", "0.42");
  $("#iconSizes").innerHTML = [14, 16, 18, 20, 24].map((s) => `<div style="display:grid;gap:10px;justify-items:center">${["chat", "tasks", "baton", "dial"].map((n) => icon(n, { size: s })).join("")}<span class="mono t4">${s}</span></div>`).join("");
});
