// 06 · Avatars and engine marks
Q.section("identity", (el) => {
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>06</i>身份</span><div><h2>四季布偶剧</h2>
      <p>Quattro 的“四”成了春、夏、秋、冬四班演员，每班四位，由林鹿团长领场。在群聊里，展开的蝠翼、竖起的兔耳、弯下的貘鼻都能帮你认出说话的人。成员的职责和引擎写在名字旁。</p></div></div>

    <div class="sub"><h3>团长与四季剧班</h3><span class="label">悬停看表情</span></div>
    <div class="board-spec"><div class="av-set" id="avSet"></div>
      <p class="note" style="margin-top:22px">在 88 单位的方框里剪出毛毡外形，用深灰线收边，再缝上耳衬、口鼻或尾尖。薄荷绿、丁香紫和霜蓝搭配中性布色。只有团长戴一对分枝鹿角。</p></div>

    
    <div class="sub"><h3>分配</h3></div>
    <div class="board-spec"><div class="av-row" id="avTeam"></div>
      <p class="note" style="margin-top:18px">负责人固定使用林鹿团长。新成员按稳定 ID 从本群尚未分配的布偶中选取一位，选定后将形象保存在成员资料里。四班合计可分给 16 位成员。</p></div>

    <div class="sub"><h3>尺寸</h3></div>
    <div class="board-spec"><div class="av-row" id="avSizes"></div>
      <p class="note" style="margin-top:16px">团队页用 88 或 56 px，任务详情用 40 px，对话用 28 px，面板和胶囊用 20 px。小尺寸收起针脚，保留剪影和脸部拼布。石墨和纸白底板均按边长的 32% 切圆角。</p></div>

    <div class="sub"><h3>正在输入</h3></div>
    <div class="board-spec"><div id="avTyping" style="display:flex;align-items:center;gap:16px"></div>
      <p class="note" style="margin-top:14px">布偶平时静止。悬停时眨一次眼，耳衬、额毛或布片随之轻颤。输入时视线垂下再抬起，嘴巴轻轻开合，直到回复到达。系统或页面启用减少动态效果时，布偶保持静止。</p></div>

    <div class="sub"><h3>成员信息行</h3><span class="label">名字 · 角色 · 引擎</span></div>
    <div class="board-spec" style="display:grid;gap:14px" id="avRows"></div>

    <div class="sub"><h3>引擎标识</h3><span class="label">官方标识</span></div>
    <div class="grid g2">
      <div class="cell"><span class="label"><i>A</i>选择器</span><div style="margin-top:18px"><div class="seg" data-seg id="engineSeg"><span class="thumb"></span></div></div><p class="cap">彩色标识只在被选中时出现；其余随文字色。</p></div>
      <div class="cell"><span class="label"><i>B</i>元信息</span><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:18px" id="engineChips"></div><p class="cap">chip 与按钮同高，同一行永远对齐。</p></div>
    </div>`;
}, () => {
  const { $, $$, I, E, M, tile } = Q, { FORMS, FORM_IDS, assign } = QAvatars;
  const companies = [["director", "领场"], ["spring", "春班"], ["summer", "夏班"], ["autumn", "秋班"], ["winter", "冬班"]];
  $("#avSet").innerHTML = companies.map(([season, label]) => {
    const figures = FORM_IDS.filter(id => FORMS[id].season === season).map(form => {
      const { cn, lead } = FORMS[form];
      return `<figure>${tile({ name: cn, form }, lead ? "av--2xl" : "av--xl")}<figcaption>${cn}</figcaption></figure>`;
    });
    return `<div class="av-company"><h4>${label}</h4><div class="av-cast">${figures.join("")}</div></div>`;
  }).join("");

  // a mixed team assigned the way the app does it: unique forms, stable per id
  const taken = [];
  const team = [["lead", "负责人", true], ["林舟", "研究"], ["阿岚", "写作"], ["Mia", "设计"], ["周雨", "财务"], ["ops", "运维"], ["研究员", "资料"], ["Theo", "销售"]].map(([name, role, lead]) => {
    const a = assign(name, { lead, taken }); taken.push(a.form); return { name, role, lead, ...a };
  });
  $("#avTeam").innerHTML = team.map((m) => `<figure>${tile(m, "av--lg")}<figcaption>${m.name} · ${m.role}</figcaption></figure>`).join("");

  $("#avSizes").innerHTML = [["av--2xl", 88], ["av--xl", 56], ["av--lg", 40], ["", 28], ["av--sm", 20]].map(([c, px]) => `<figure>${tile(M.be2, c)}<figcaption>${px}</figcaption></figure>`).join("")
    + `<figure><span style="display:flex;gap:6px">${["lead", "fe", "be", "be2", "rv"].map((n) => tile(M[n], "av--sm")).join("")}</span><figcaption>20 · 一个群</figcaption></figure>`;

  $("#avTyping").innerHTML = `<div style="width:300px">${Q.typing(["be2", "lead"])}</div>`;

  const rows = [
    [team[1], "agy", "gemini-4-carbon", true],
    [team[2], "claude", "sonnet-5.5", false],
    [M.be2, "codex", "gpt-6.2-sol", false],
  ];
  $("#avRows").innerHTML = rows.map(([m, eng, model, working]) => `<div style="display:flex;align-items:center;gap:12px">${tile(m)}<span class="who"><b style="font-weight:600">${m.name}</b><span class="role">${m.role}</span>${working ? Q.workDot() : ""}</span><span class="grow"></span><span class="eng">${E(eng, { size: 13 })}${model}</span></div>`).join("");

  const ENG = [["claude", "Claude Code"], ["codex", "Codex"], ["agy", "Antigravity"]];
  const seg = $("#engineSeg");
  seg.insertAdjacentHTML("beforeend", ENG.map(([id, n], i) => `<button class="${i === 0 ? "on" : ""}" data-e="${id}">${E(id, { mode: i === 0 ? "color" : "mono" })}${n}</button>`).join(""));
  $$("button", seg).forEach((b) => b.addEventListener("click", () => $$("button", seg).forEach((x) => (x.firstElementChild.outerHTML = E(x.dataset.e, { mode: x === b ? "color" : "mono" })))));
  delete seg.dataset.ready; Q.initSeg(seg);
  $("#engineChips").innerHTML = [["codex", "Codex · gpt-6.2-sol"], ["claude", "Claude Code · opus-5.5"], ["agy", "Antigravity · gemini-4-carbon"]].map(([e, t]) => `<span class="chip">${E(e, { size: 13 })}${t}</span>`).join("") + `<button class="btn">${I("dial", 16)}设置</button>`;
});
