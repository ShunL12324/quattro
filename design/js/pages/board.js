// Page B · board (read-only)
Q.pages.board = (host) => {
  const { track } = Q;
  const col = (idx, name, stage, cards) => `<div class="col"><div class="col-head"><span class="idx">0${idx}</span><span class="nm">${name}</span><span class="mono t4">${cards.length}</span>${track(stage, { bare: true })}</div>
    <div class="col-body">${cards.length ? cards.map(Q.card).join("") : `<div class="col-empty"></div>`}</div></div>`;
  host.innerHTML = Q.win(`<div class="shell">${Q.rail()}<section class="canvas"><div class="board">
    ${col(1, "待开始", 0, [{ id: 15, title: "发布流程脚本", stage: 0 }, { id: 16, title: "命令面板 Ctrl K", stage: 0, owner: "fe" }])}
    ${col(2, "进行中", 1, [{ id: 12, title: "登录页 500 报错修复", stage: 1, owner: "be", flags: ["review"], branch: "q/12-login-fix" }, { id: 13, title: "设置页按新设计稿重做", stage: 1, owner: "fe", flags: ["review"], branch: "q/13-settings" }, { id: 14, title: "数据库迁移脚本", stage: 1, owner: "be2", flags: ["needs"], note: "等你决定是否保留 users_v1" }, { id: 17, title: "运行日志按事件分组", stage: 1, owner: "be", working: true, note: "解析 stream-json 事件类型" }])}
    ${col(3, "已完成", 2, [{ id: 9, title: "群聊消息分页", stage: 2, owner: "be" }, { id: 10, title: "应用图标", stage: 2, owner: "fe" }, { id: 11, title: "唤醒预算", stage: 2, owner: "lead" }, { id: 8, title: "调研：Antigravity 第三方调用条款", stage: 2, owner: "lead" }])}
  </div></section></div>`, { group: { name: "quattro", view: "board" } });
};
