(() => {
  const { $, all, i, av, seg } = Q;
  // The sample tasks, for the search palette and the finished window; the map itself is drawn in the app only.
  const stages = [
    ["queued", "待开始"],
    ["active", "进行中"],
    ["done", "已完成"],
  ];
  const cards = [
    [108, "同步远程电脑上的知识库", "otto", 0],
    [
      104,
      "知识库支持浏览、编辑和恢复版本",
      "mira",
      1,
      "",
      [
        [101, "按文件夹浏览", "iris", 2],
        [102, "编辑 Markdown", "mira", 2],
        [103, "恢复指定版本", "kai", 1],
      ],
    ],
    [105, "附件一键存入知识库", "mira", 1],
    [109, "迁移旧项目的附件记录", "kai", 1, "受阻"],
    [99, "项目文档的访问权限", "lead", 2],
    [97, "在消息中引用资料", "otto", 2],
  ];
  const allCards = [...cards, ...cards[1][5]];
  const initialDone = () => new Set(allCards.filter((c) => c[3] === 2).map((c) => String(c[0])));
  function taskState(stage, flag) {
    if (flag === "受阻") return { label: flag, tone: "bad" };
    if (flag === "待你决定") return { label: flag, tone: "warn" };
    return { label: stages[stage][1], tone: ["", "doing", "good"][stage] };
  }
  const resolve = (item, finished) => {
    const [id, title, owner, stage, flag, children] = item;
    const kids = children?.map((c) => resolve(c, finished));
    const done = kids ? kids.every((c) => c[3] === 2) : finished.has(String(id));
    return [id, title, owner, done ? 2 : stage === 2 ? 1 : stage, done ? "" : flag, kids];
  };
  const currentTasks = (finished = initialDone()) => cards.map((item) => resolve(item, finished));
  // Same structure and search as ui/Finished.tsx. The sample fits in the first page.
  function finishedWindow(app) {
    const finished = app.finishedTasks ?? initialDone();
    const done = cards.map((c) => resolve(c, finished)).filter((c) => c[3] === 2);
    return ["已完成的任务", `<label class="finished-find">${i("search")}
      <input type="text" placeholder="搜索已完成的任务" aria-label="搜索已完成的任务"><small>${done.length}</small>
      </label><div class="finished-list">
      ${done.map(([id, title, name]) => `<button class="finished-row" data-act="task" data-id="${id}" data-owner="${name}">
        ${i("check")}<span class="clip fill" ${Q.tip(title)}>${title}</span>
        <span class="finished-who" ${Q.tip(Q.shownName(name))}>${av(name, 20)}</span>
      </button>`).join("")}
      <p class="finished-none" hidden>没有匹配的已完成任务</p></div>`];
  }
  function bindFinished(dialog) {
    const list = $(".finished-list", dialog);
    const rows = all(".finished-row", list);
    const input = $(".finished-find input", dialog);
    input.addEventListener("input", () => {
      if (!list.style.height) list.style.height = list.offsetHeight + "px";
      const words = input.value.trim().toLowerCase().split(/\s+/);
      let count = 0;
      for (const row of rows) {
        const text = `#${row.dataset.id} ${row.textContent} ${row.dataset.owner}`.toLowerCase();
        row.hidden = !words.every((word) => text.includes(word));
        if (!row.hidden) count++;
      }
      $(".finished-find small", dialog).textContent = count;
      $(".finished-none", list).hidden = count > 0;
      list.scrollTop = 0;
    });
  }
  // The panel's tabs, in the app's order (PANEL_PAGES).
  const tabs = (key) =>
    seg(
      [
        ["tasks", "任务"],
        ["changes", "改动"],
        ["files", "文件"],
        ["members", "成员"],
        ["library", "知识"],
        ["group", "项目设置"],
      ],
      key,
      "tab",
      "侧栏显示的内容",
    );
  // The map is app-only (glassmap.css): the handbook's tasks tab says so quietly.
  const tasksPane = () => `<div class="listing">${Q.paneState("任务地图只在软件里绘制")}
    ${Q.quietLine("已完成", cards.filter((c) => c[3] === 2).length, "finished")}</div>`;
  Object.assign(Q, { stages, cards, tabs, tasksPane, finishedWindow, bindFinished, taskState, currentTasks });
})();
