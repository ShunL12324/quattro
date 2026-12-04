// 04 · Tech stack
Q.section("stack", (el) => {
  const rows = [
    ["Tailwind CSS 4.3", true, "CSS 优先的 <span class=\"mono\">@theme inline</span> 直接映射 token 变量，主题由 <span class=\"mono\">[data-theme]</span> 控制。只当工具类层用；仪表、灯这些组件样式写在组件 CSS 里。"],
    ["Motion 15", true, "全部位移动画：弹簧、layout / layoutId（任务行 → 详情的共享元素、列表重排）、AnimatePresence、<span class=\"mono\">pathLength</span> 描线。<span class=\"mono\">LazyMotion + m</span> 按需加载。这份设计稿里的动效就是用它的浏览器版写的。"],
    ["Base UI 1.9", true, "无样式的 Dialog、Popover、Menu、Tooltip，负责焦点与可访问性。"],
    ["cmdk", true, "Ctrl / ⌘K 命令面板：切群、跳任务、打开设置。"],
    ["react-virtuoso", true, "聊天列表：反向滚动、贴底、可变高度开箱即用。"],
    ["@dnd-kit", false, "看板只读：阶段对应真实的 worktree / 合并状态，由成员推进。"],
    ["GSAP · Rive · Lottie", false, "与 Motion 重叠，或需要额外的设计师管线。"],
    ["图标库", false, "图标全部手绘；引擎使用各家官方标识。"],
  ];
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>04</i>技术</span><div><h2>技术选型</h2>
      <p>设计原语是唯一来源，库只负责行为和动效，不带来自己的视觉。</p></div></div>
    <table class="spec-table">
      <thead><tr><th style="width:190px">库</th><th style="width:80px">结论</th><th>理由</th></tr></thead>
      <tbody>${rows.map(([n, ok, t]) => `<tr><td>${n}</td><td class="${ok ? "" : "pill-hide"}">${ok ? "采用" : "不用"}</td><td>${t}</td></tr>`).join("")}</tbody>
    </table>`;
});
