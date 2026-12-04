// Page D · team: member detail with run log (the only place command-level detail appears).
Q.pages.team = (host) => {
  const { I, E, M, tile } = Q;
  const log = [["14:36", "turn", "被 @lead 唤醒 · #17"], ["14:36", "tool", "shell: cargo test -p quattro engine"], ["14:36", "tool", "edit: crates/quattro/src/engine.rs"], ["14:37", "tool", "shell: cargo test -p quattro"], ["14:37", "say", 'quattro say "@lead 事件分组完成一半…"'], ["14:37", "tool", 'shell: git commit -m "group log events"'], ["14:31", "err", "上一轮：codex exited with status 1 (rate limited)"]];
  host.innerHTML = Q.win(`<div class="shell">${Q.rail()}<section class="canvas canvas--page"><div class="page">
    <nav class="subnav"><span class="label"><i>quattro</i>团队</span>${["lead", "fe", "be", "be2", "rv"].map((n) => `<a class="${n === "be" ? "on" : ""}">${tile(M[n], "av--sm")}${n}${n === "be" ? Q.workDot() : ""}<span class="grow"></span><span class="t4 small">${M[n].role}</span></a>`).join("")}<span class="label" style="margin-top:14px">负责人按需招募</span></nav>
    <div class="page-body">
      <div class="page-title">${tile(M.be, "av--xl")}<h2>be <span class="t3 small">后端</span></h2><span class="chip">${E("codex", { size: 13 })}Codex · gpt-6.2-sol</span><button class="btn">${I("dial", 16)}配置</button></div>
      <div class="set-group mem-grid"><div><span class="label">此刻</span><div class="mem-v">${I("stage-active", 14)}#17 运行日志按事件分组</div></div><div><span class="label">今天</span><div class="mem-v">7 轮 · 完成 2 张卡</div></div><div><span class="label">角色</span><div class="mem-v t2">后端 · Rust 服务与 API</div></div></div>
      <span class="label" style="margin:22px 0 10px">运行记录</span>
      <div class="log">${log.map(([ts, k, t]) => `<div class="log-line ${k}"><span class="ts">${ts}</span><span class="kind">${k}</span><span class="txt">${t}</span></div>`).join("")}</div>
    </div></div></section></div>`, { group: { name: "quattro · 团队" } });
};
