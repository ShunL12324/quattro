(() => {
  const { i, av, seg, btn } = Q;
  const stages = [
    ["queued", "待开始"],
    ["active", "进行中"],
    ["done", "已完成"],
  ];
  const cards = [
    [108, "同步远程电脑上的群资料", "otto", 0, "等 #104"],
    [
      104,
      "群资料库支持浏览、编辑和恢复版本",
      "mira",
      1,
      "",
      [
        [101, "按文件夹浏览", "iris", 2],
        [102, "编辑 Markdown", "mira", 2],
        [103, "恢复指定版本", "kai", 1],
      ],
    ],
    [105, "附件一键存入群资料", "mira", 1],
    [109, "迁移旧群的附件记录", "kai", 1, "受阻"],
    [99, "群文档的访问权限", "lead", 2],
    [97, "在消息中引用资料", "otto", 2],
  ];
  function card([id, title, name, stage, flag, children]) {
    const label = flag === "受阻" ? "bad" : flag === "待你决定" ? "need" : "";
    return `<article class="task-card ${stage === 2 ? "done" : ""}">
      <button class="task-body stack" data-act="task" data-id="${id}">
        <span class="task-title" title="${title}">${title}</span>
        <span class="line meta">
          ${av(name, 19)}${name}
          ${flag ? `<span class="tag ${label}">${i(label === "bad" ? "stage-blocked" : label ? "beacon" : "clock", 13)}${flag}</span>` : ""}
          <span class="fill"></span>
          ${children ? `<span class="line" aria-label="完成 2 项，共 3 项"><span class="progress"><i></i><i></i><i></i></span>2 / 3</span>` : i("stage-" + stages[stage][0], 15)}
          #${id}
        </span>
      </button>
      ${children ? `<div class="subtasks">${children.map(([num, text, who, state]) => `<button class="line" data-act="task" data-id="${num}">${i("stage-" + stages[state][0], 15)}<span class="clip fill">${text}</span>${av(who, 18)}</button>`).join("")}</div>` : ""}
    </article>`;
  }
  const board = (expanded) =>
    stages
      .map(([icon, label], j) => {
        const list = cards.filter((c) => c[3] === j);
        return `<details class="stage" ${j === 1 || expanded ? "open" : ""}><summary class="line section-title">${i("stage-" + icon, 16)}<b>${label}</b><span class="fill"></span>${list.length}${i("chevron-right", 14)}</summary>
      <div class="stack">${list.map(card).join("")}</div></details>`;
      })
      .join("");
  const tabs = (key) =>
    seg(
      [
        ["board", "任务", "tasks"],
        ["changes", "改动", "branch"],
        ["files", "文件", "folder"],
        ["library", "资料", "library"],
        ["group", "群设置", "dial"],
      ],
      key,
      "tab",
    );
  function taskDetail(id) {
    const [num, title, owner, stage, flag, children] = [...cards, ...cards[1][5]].find((c) => c[0] === +id) || cards[1];
    return `<div class="detail stack">
      <div class="spread">${btn("任务", "back", "reply", "ghost mini")}<small>#${num}</small></div>
      <h2>${title}</h2>
      <div class="line">${av(owner, 24)}${owner}<span class="fill"></span>${i("stage-" + stages[stage][0], 16)}${stages[stage][1]} ${flag || ""}</div>
      ${
        children
          ? `<p>从群里的文件夹找到文档。编辑并保存后可以查看历史记录，恢复时保留现有版本。</p><h3>子任务 · 2 / 3</h3>${children.map(card).join("")}`
          : `<p>${flag === "受阻" ? "等待旧群数据的访问权限。" : "由 " + owner + " 负责，完成后在群内回报验证结果。"}</p>`
      }
      ${btn("在对话中引用", "cite", "hash", "", `data-id="${num}"`)}
    </div>`;
  }
  Object.assign(Q, { stages, cards, card, board, tabs, taskDetail });
})();
