// 10 · Layout: the app's current structure, kept, with its measures written down.
Q.section("layout", (el) => {
  el.innerHTML = `<div class="sec-head"><span class="label num"><i>10</i>布局</span><div><h2>布局</h2>
    <p>结构不变：<b>群栏 · 对话 · 侧栏</b>。对话和侧栏是一张向内收的纸（左上圆角 16），比窗框亮一级；侧栏再亮一级。要改的是尺寸和次序：对话有固定的阅读宽度，侧栏里成员在上、页签在下，成员行展开时把页签往下推，但页签永远可见。</p></div></div>
    <div class="cell" style="padding:20px">
      <div class="diagram" style="grid-template-columns:232px 1fr 344px;grid-template-rows:44px 1fr;height:420px">
        <div style="grid-column:1/4">标题栏 44 · 左侧品牌，右侧窗口按钮</div>
        <div class="dz" style="grid-template-rows:32px 1fr 36px"><div class="z">搜索 32</div><div class="z">群行 36 · 间隔 2<br/>其他电脑的群在主机名下面</div><div class="z">设置 36</div></div>
        <div class="dz" style="grid-template-rows:52px 1fr auto"><div class="z">群头 52 · 群名、路径、“N 件待你决定”、侧栏开关</div><div class="z">对话 · 阅读宽度 760 居中 · 两侧至少 28<br/>头像 32 + 12 + 正文</div><div class="z">输入框 · 与对话同宽 · 底部留 20</div></div>
        <div class="dz" style="grid-template-rows:auto 44px 1fr"><div class="z" style="height:150px">成员 · 空闲 40 · 工作中 58<br/>展开时向下推</div><div class="z">页签 32：任务 · 改动 · 文件 · 资料 · 群设置</div><div class="z">页签内容 · 详情在这里打开，不遮对话</div></div>
      </div></div>
    <table class="table3" style="margin-top:18px"><thead><tr><th>窗口宽度</th><th>变化</th></tr></thead><tbody>
      <tr><td>≥ 1280</td><td>三栏都在：232 · 对话 · 344。</td></tr>
      <tr><td>1024 – 1279</td><td>群栏 200，侧栏 300；对话阅读宽度随窗口收窄，最小 520。</td></tr>
      <tr><td>&lt; 1024</td><td>侧栏变成从右侧滑出的抽屉（344，gentle 弹簧，遮罩 90ms）；Ctrl/⌘ \\ 开关。</td></tr>
      <tr><td>&lt; 840</td><td>群栏也收起，点群名打开。</td></tr>
    </tbody></table>`;
});
