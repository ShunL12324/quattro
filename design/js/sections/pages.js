// 10 · Pages: full-size mockups built from js/pages/*.js
Q.section("pages", (el) => {
  const sub = (t, label, extra = "") => `<div class="sub"><h3>${t}</h3>${label ? `<span class="label">${label}</span>` : ""}${extra}</div>`;
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>10</i>页面</span><div><h2>页面</h2>
      <p>真实尺寸（1280 × 800）的页面稿，用上面的组件拼成。主界面可交互。</p></div></div>
    ${sub("A · 群对话 + 侧栏", "可交互", `<span class="grow"></span><button class="btn btn--sm" id="playReply"><span data-i="reply" data-size="14"></span>演示：回复一个请求</button>`)}
    <div class="win-fit" id="pageMain"></div>
    <p class="note" style="margin-top:14px">侧栏上面是成员（最后一格可以手动加人），下面<b>只放需要你答复的事</b>；进展在看板里（标题栏的“对话 / 看板”切换）。点<b>回复</b>：回复条展开 → 打字 → 发送，气泡从输入框升起 → 决策卡原位显示“已答复”、收起、计数滚到 0，换成一行“没有需要你决定的事” → “lead 正在输入” → lead 把决定转给 be2。</p>
    ${sub("B · 看板", "只读")}<div class="win-fit" id="pageBoard"></div>
    ${sub("C · 任务详情")}<div class="win-fit" id="pageDetail"></div>
    ${sub("D · 团队 · 成员运行记录", "命令级信息只在这里")}<div class="win-fit" id="pageTeam"></div>
    ${sub("E · 设置 · 本群", "macOS 窗体")}<div class="win-fit" id="pageSettings"></div>
    ${sub("F · 空状态 · 新建群")}<div class="grid g2" id="pageEmpty"></div>`;
  const { $ } = Q;
  Q.pages.main($("#pageMain"));
  Q.pages.board($("#pageBoard"));
  Q.pages.detail($("#pageDetail"));
  Q.pages.team($("#pageTeam"));
  Q.pages.settings($("#pageSettings"));
  Q.pages.empty($("#pageEmpty"));
}, () => {
  Q.pages.mainWire();
  Q.pages.settingsWire();
  Q.assemble(Q.$("#emptyMark"), 56);
});
