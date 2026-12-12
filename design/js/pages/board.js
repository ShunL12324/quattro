(() => {
  const { $, all, i, av, seg, btn, animate } = Q;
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
  function card([id, title, name, stage, flag, children], canFinish = false) {
    const label = flag === "受阻" ? "bad" : flag === "待你决定" ? "need" : "";
    const done = stage === 2;
    const symbol = i(done ? "check" : "stage-" + stages[stage][0], done ? 18 : 21);
    const finish = canFinish === true && !flag && stage === 1;
    const action = (html, text) =>
      `<button class="task-state" data-act="complete" title="演示完成 · ${text}" aria-label="演示完成 · ${text}">${html}</button>`;
    return `<article class="task-card ${done ? "done" : ""}" data-task="${id}">
      ${finish && !children ? action(symbol, title) : `<span class="task-state" title="${stages[stage][1]}">${symbol}</span>`}
      <button class="task-body stack" data-act="task" data-id="${id}">
        <span class="task-title" title="${title}">${title}</span>
        <span class="line meta">
          ${av(name, 19)}${name}
          ${flag ? `<span class="tag ${label}">${i(label === "bad" ? "stage-blocked" : label ? "beacon" : "clock", 13)}${flag}</span>` : ""}
          <span class="fill"></span>
          ${children ? `<span class="task-count">${done ? 3 : 2} / 3</span>` : ""}
          #${id}
        </span>
      </button>
      ${
        finish && id === 105
          ? `<div class="verify-task spread"><small>验证附件可用性</small>${btn("开始验证", "verifyTask", "", "mini primary")}</div>`
          : children && !done
            ? `<div class="subtasks">${children
                .map(([num, text, who, state]) => {
                  const mark = i("stage-" + stages[state][0], 16);
                  return `<div class="line">${finish && state === 1 ? action(mark, text) : mark}
          <button class="line fill" data-act="task" data-id="${num}"><span class="clip fill">${text}</span>${av(who, 18)}</button></div>`;
                })
                .join("")}</div>`
            : ""
      }
    </article>`;
  }

  function ring(total, n) {
    // Leave a constant optical gap between the rounded ends of adjacent segments.
    const step = 360 / total;
    return `<svg class="dial" viewBox="0 0 40 40" aria-hidden="true">${Array.from(
      { length: total },
      (_, j) =>
        `<circle transform="rotate(${j * step - 79} 20 20)" cx="20" cy="20" r="17" pathLength="360" stroke-dasharray="${step - 22} 360" class="${j < n ? "earned" : ""}"/>`,
    ).join("")}</svg>`;
  }

  const resolve = (item, finished) => {
    const [id, title, owner, stage, flag, children] = item;
    if (finished.has(String(id))) return [id, title, owner, 2, "", children?.map((c) => resolve(c, finished))];
    if (id === 108 && finished.has("104")) return [id, title, owner, stage];
    return item;
  };
  function board(expanded = false, finished = new Set()) {
    const items = cards.map((c) => resolve(c, finished));
    const n = items.filter((c) => c[3] === 2).length;
    return `<section class="board">
      <div class="board-head spread"><div><h3>任务进度</h3><small aria-live="polite">已完成 <span class="total">${n}</span> / ${items.length} 项</small></div>${ring(items.length, n)}</div>
      ${[1, 0, 2]
        .map((j) => {
          const list = items.filter((c) => c[3] === j);
          return `<details class="stage" data-stage="${j}" ${j === 1 || expanded ? "open" : ""} ${list.length ? "" : "hidden"}>
        <summary class="line section-title"><b>${stages[j][1]}</b><span class="count">${list.length}</span>${i("chevron-right", 14)}</summary>
        <div class="stack">${list.map((c) => card(c, true)).join("")}</div></details>`;
        })
        .join("")}</section>`;
  }

  const lastSet = () => new Set(["104", "103", "109", "108"]);
  function celebrate(board) {
    const head = $(".board-head", board);
    const title = $("h3", head);
    title.textContent = "全部任务已完成";
    Q.arrive(title);
    const dial = $(".dial", head);
    for (const part of all("circle", dial)) {
      animate(
        part,
        [{ strokeDasharray: part.getAttribute("stroke-dasharray") }, { strokeDasharray: "60 360" }],
        "shift",
        "flow",
      );
      part.setAttribute("stroke-dasharray", "60 360");
    }
    dial.insertAdjacentHTML(
      "beforeend",
      '<path class="ok" d="M13 20l5 5 10-11" pathLength="1" stroke-dasharray="1" stroke="currentColor" fill="none"/>',
    );
    animate($("path", dial), [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], "step", "ease", 160);
    head.insertAdjacentHTML(
      "afterend",
      `<div class="report-next">${btn("回到对话", "toChat", "chat", "primary")}</div>`,
    );
    const next = head.nextElementSibling;
    animate(
      next,
      [
        { height: "0px", opacity: 0 },
        { height: next.offsetHeight + "px", opacity: 1 },
      ],
      "shift",
      "flow",
    );
    for (const stage of all(".stage:not([data-stage='2'])", board)) {
      const finish = animate(
        stage,
        [
          { height: stage.offsetHeight + "px", opacity: 1 },
          { height: "0px", opacity: 0 },
        ],
        "shift",
        "flow",
      );
      if (finish) finish.onfinish = () => (stage.hidden = true);
      else stage.hidden = true;
    }
    $('[data-stage="2"]', board).open = true;
  }
  async function complete(button) {
    const board = button.closest(".board");
    if (!board || board.hasAttribute("aria-busy")) return;
    board.setAttribute("aria-busy", "true");
    const row = button.closest(".task-card");
    const app = board.closest(".desktop");
    const item = cards.find((c) => String(c[0]) === row.dataset.task);
    const finished = app?.finishedTasks ?? new Set();
    finished.add(row.dataset.task);
    if (item[5]) finished.add("103");
    if (app) app.finishedTasks = finished;
    const current = $('[data-stage="1"]', board),
      done = $('[data-stage="2"]', board);
    const dial = $(".dial", board),
      next = $("circle:not(.earned)", dial);
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, Q.reduced() ? 0 : ms));
    row.classList.add("processing");
    button.innerHTML = i("check", 18);
    Q.iconMotion($("svg", button), true);
    animate(button, [{ scale: ".7" }, { scale: "1.12" }, { scale: "1" }]);
    if (item[5]) $(".task-count", row).textContent = "3 / 3";
    await delay(310);
    if (!board.isConnected) return;
    // Gather the child labels under their parent without clipping the last line.
    const list = $(".subtasks", row);
    if (list) {
      const h = list.offsetHeight;
      all(":scope > .line", list).forEach((line, j) => {
        const y = list.getBoundingClientRect().top - line.getBoundingClientRect().top - 16;
        animate(
          line,
          [
            { transform: "none", opacity: 1 },
            { opacity: 0, offset: 0.42 },
            { transform: `translateY(${y}px) scale(.9)`, opacity: 0 },
          ],
          "step",
          "flow",
          j * 12,
        );
      });
      const fold = animate(list, [{ height: h + "px" }, { height: "0px" }], 284, "flow");
      if (fold) await fold.finished;
      list.remove();
      $(".task-state", row).innerHTML = i("check", 18);
      $(".task-state", row).classList.add("ok");
    }
    if (!row.isConnected) return;
    // Move the real title to its final slot. Measure adjacent rows before
    // changing the DOM, then play the position differences back to zero.
    const from = $(".task-state", row).getBoundingClientRect(),
      to = dial.getBoundingClientRect();
    const theta = ((all(".earned", dial).length + 0.5) * Math.PI * 2) / cards.length;
    const dx = to.x + to.width * (0.5 + 0.425 * Math.sin(theta)) - from.x - from.width / 2;
    const dy = to.y + to.height * (0.5 - 0.425 * Math.cos(theta)) - from.y - from.height / 2;
    if (!Q.reduced()) {
      const dot = document.createElement("span");
      dot.className = "flight";
      dot.innerHTML = i("check", 14);
      dot.style.left = from.x + from.width / 2 - 9 + "px";
      dot.style.top = from.y + from.height / 2 - 9 + "px";
      document.body.append(dot);
      const pass = animate(
        dot,
        [
          { transform: "none" },
          { transform: `translate(${dx * 0.35}px,${dy * 0.82}px) scale(.5)`, offset: 0.52 },
          { transform: `translate(${dx}px,${dy}px) scale(.21)` },
        ],
        "shift",
        "flow",
      );
      pass.onfinish = pass.oncancel = () => dot.remove();
      await pass.finished;
    }
    if (!board.isConnected) return;
    next.classList.add("earned");
    Q.roll($(".total", board), all(".earned", dial).length);
    animate(next, [{ strokeDasharray: "0 360" }, { strokeDasharray: next.getAttribute("stroke-dasharray") }]);
    animate(dial, [{ scale: "1" }, { scale: "1.12" }, { scale: "1" }], "step", "settle");
    board.classList.add("moving");
    const elements = all(".task-card,.stage summary", board).filter((el) => el.offsetHeight);
    const positions = elements.map((el) => el.getBoundingClientRect().top);
    const wasOpen = done.open;
    done.open = true;
    $(".stack", done).prepend(row);
    row.className = "task-card done landing";
    $(".task-state", row).outerHTML = `<span class="task-state">${i("check", 18)}</span>`;
    if (item[5]) $('[data-task="108"] .tag', board)?.remove();
    for (const area of [current, done]) Q.roll($(".count", area), all(".task-card", area).length);
    const bottom = row.getBoundingClientRect().bottom;
    for (const [j, el] of elements.entries()) {
      const y = positions[j] - el.getBoundingClientRect().top;
      if (!y) continue;
      if (el === row) {
        const elevation = Q.token("lift");
        animate(
          row,
          [
            { translate: "0 " + y + "px", scale: "1", boxShadow: "none" },
            { translate: "0 " + y + "px", scale: ".97", boxShadow: elevation, offset: 0.16 },
            { translate: "none", scale: ".97", boxShadow: elevation, offset: 0.83 },
            { translate: "none", scale: "1", boxShadow: "none" },
          ],
          460,
          "flow",
        );
      } else animate(el, [{ translate: "0 " + y + "px" }, { translate: "none" }], "step", "ease");
    }
    if (!wasOpen)
      for (const el of all(".task-card:not(.landing)", done)) {
        animate(
          el,
          [
            { opacity: 0, translate: "0 -5px" },
            { opacity: 1, translate: "none" },
          ],
          "step",
          "ease",
          160,
        );
      }
    const panel = board.closest(".panel-content");
    if (panel) {
      const target = bottom - panel.getBoundingClientRect().top + 26 + panel.scrollTop;
      if (target > panel.clientHeight + panel.scrollTop)
        panel.scrollTo({ top: target - panel.clientHeight, behavior: Q.reduced() ? "instant" : "smooth" });
    }
    await delay(460);
    row.classList.remove("landing");
    board.classList.remove("moving");
    if (!board.isConnected) return;
    if (!$("circle:not(.earned)", dial)) celebrate(board);
    board.removeAttribute("aria-busy");
  }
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
  function taskDetail(id, finished = new Set()) {
    const [num, title, owner, stage, flag, children] = resolve(
      [...cards, ...cards[1][5]].find((c) => c[0] === +id) || cards[1],
      finished,
    );
    return `<div class="detail stack">
      <div class="spread">${btn("任务", "back", "reply", "ghost mini")}<small>#${num}</small></div>
      <h2>${title}</h2>
      <div class="line">${av(owner, 24)}${owner}<span class="fill"></span>${i("stage-" + stages[stage][0], 16)}${stages[stage][1]} ${flag || ""}</div>
      ${
        children
          ? `<p>从群里的文件夹找到文档。编辑并保存后可以查看历史记录，恢复时保留现有版本。</p>
            <h3>子任务 · ${stage === 2 ? 3 : 2} / 3</h3>
            <div class="detail-tasks">${children.map(card).join("")}</div>`
          : `<p>${flag === "受阻" ? "等待旧群数据的访问权限。" : "由 " + owner + " 负责，完成后在群内回报验证结果。"}</p>`
      }
      ${btn("在对话中引用", "cite", "hash", "", `data-id="${num}"`)}
    </div>`;
  }
  Object.assign(Q, { stages, cards, card, board, lastSet, celebrate, complete, tabs, taskDetail });
})();
