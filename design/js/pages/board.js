(() => {
  const { $, all, i, av, seg, btn, animate } = Q;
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
  const archive = [
    "远程电脑配对", "项目内搜索", "粘贴文件路径", "引用任务卡", "资料版本记录",
    "保留成员草稿", "恢复聊天位置", "分页加载消息", "合并改动预览", "切换深浅主题",
    "简体中文界面", "下载远程附件", "窗口缩放", "查看工具调用", "用量明细",
    "任务依赖", "展示引擎状态", "成员头像", "添加成员", "创建第一个项目",
  ].map((title, j) => [96 - j, title, ["mira", "otto", "kai", "iris"][j % 4], 2]);
  const historyCards = [...cards, ...archive];
  const allCards = [...historyCards, ...cards[1][5]];
  const initialDone = () => new Set(allCards.filter((c) => c[3] === 2).map((c) => String(c[0])));
  function taskState(stage, flag) {
    if (flag === "受阻") return { label: flag, tone: "bad" };
    if (flag === "待你决定") return { label: flag, tone: "warn" };
    return { label: stages[stage][1], tone: ["", "doing", "good"][stage] };
  }
  function card([id, title, name, stage, flag, children], canFinish = false, demo = false, finished = initialDone()) {
    const label = flag === "受阻" ? "bad" : flag === "待你决定" ? "need" : "";
    const done = stage === 2;
    const symbol = i(done ? "check" : label === "bad" ? "stage-blocked" : "stage-" + stages[stage][0], done ? 18 : 21);
    const remaining = children?.filter((c) => c[3] !== 2).length;
    const finish = canFinish === true && !flag && stage === 1 && (!children || remaining === 1);
    const action = (html, text) =>
      `<button class="task-state" data-act="complete" title="演示完成 · ${text}" aria-label="演示完成 · ${text}">${html}</button>`;
    return `<article class="task-card ${done ? "done" : ""}" data-task="${id}">
      ${finish && !children ? action(symbol, title) : `<span class="task-state" title="${taskState(stage, flag).label}">${symbol}</span>`}
      <button class="task-body line" data-act="task" data-id="${id}" ${Q.tip(`#${id}  ${title} · ${Q.shownName(name)}`)}>
        <span class="task-title clip fill">${title}</span>
        ${flag ? `<span class="tag ${label}">${i(label === "bad" ? "stage-blocked" : label ? "beacon" : "clock", "inline")}${flag}</span>` : ""}
        ${children ? Q.tally(children.length - remaining, "task-count", children.length) : ""}
        <span class="line task-owner">${av(name, 19)}<small>${Q.shownName(name)}</small></span>
      </button>
      ${done ? "" : waitingFor(id, finished).map((before) => waitingChip(before, finished)).join("")}
      ${
        demo && finish && id === 105
          ? `<div class="verify-task">${btn("验证", "verifyTask", "", "mini ghost", 'title="验证附件可用性"')}</div>`
          : children && !done
            ? `<div class="subtasks">${children.filter((child) => child[3] !== 2)
                .map(([num, text, who, state]) => {
                  const mark = i("stage-" + stages[state][0], "row");
                  return `<div class="line">${finish && state === 1 ? action(mark, text) : mark}
          <button class="line fill" data-act="task" data-id="${num}"><span class="clip fill">${text}</span>${av(who, 18)}</button></div>`;
                })
                .join("")}</div>`
            : ""
      }
    </article>`;
  }

  function ring(total, n) {
    const start = `<svg class="dial" data-total="${total}" data-done="${n}" viewBox="0 0 40 40" aria-hidden="true">`;
    const circle = 'cx="20" cy="20" r="17" pathLength="360"';
    if (total > 24 || total === 1)
      return `${start}<circle ${circle} class="track"/><circle ${circle} class="earned arc" transform="rotate(-90 20 20)" stroke-dasharray="${360 * n / total} 360"/></svg>`;
    // Two round ends span 12 degrees at this radius. Keep a visible gap on dense rings.
    const step = 360 / total, dense = total >= 12, gap = dense ? 4 : Math.min(22, step * 0.4);
    return start + Array.from(
      { length: total },
      (_, j) =>
        `<circle transform="rotate(${j * step - 90 + gap / 2} 20 20)" ${circle} stroke-linecap="${dense ? "butt" : "round"}" stroke-dasharray="${step - gap} 360" class="${j < n ? "earned" : ""}"/>`,
    ).join("") + "</svg>";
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
    const done = (app.dataset.page === "historyBoard" ? historyCards : cards)
      .map((c) => resolve(c, finished)).filter((c) => c[3] === 2);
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
  function board(expanded = false, finished = initialDone(), history = false) {
    const items = (history ? historyCards : cards).map((c) => resolve(c, finished));
    const leaves = items.flatMap((c) => c[5] || [c]);
    const n = leaves.filter((c) => c[3] === 2).length;
    const order = [1, 0, 2];
    const first = order.find((j) => items.some((c) => c[3] === j));
    const progress = `<span class="board-head line">${ring(leaves.length, n)}</span>`;
    return `<section class="board">
      ${order
        .map((j) => {
          const list = items.filter((c) => c[3] === j);
          if (j === 2) return `<button class="quiet-line" data-act="finished" data-stage="2" ${list.length ? "" : "hidden"}>
            ${stages[j][1]}${Q.tally(list.length, "count")}${j === first ? progress : ""}${i("chevron-right", "inline")}</button>`;
          return `<details class="stage" data-stage="${j}" open ${list.length ? "" : "hidden"}>
        <summary class="line section-title" ${Q.tip(`总进度 · 已完成 ${n} / ${leaves.length}`)}><b>${stages[j][1]}</b>${Q.tally(list.length, "count")}${j === first ? progress : ""}${i("chevron-right", "inline")}</summary>
        <div class="stack">${list.map((c) => card(c, true, expanded, finished)).join("")}</div></details>`;
        })
        .join("")}</section>`;
  }

  const lastSet = () => new Set([...initialDone(), "103", "109", "108"]);
  function celebrate(board) {
    const head = $(".board-head", board);
    board.prepend(head);
    head.insertAdjacentHTML("afterbegin", '<small role="status">全部完成</small>');
    Q.arrive($("small", head));
    const dial = $(".dial", head);
    const full = 360 / dial.dataset.total + " 360";
    for (const part of all("circle:not(.track,.arc)", dial)) {
      animate(
        part,
        [{ strokeDasharray: part.getAttribute("stroke-dasharray") }, { strokeDasharray: full }],
        "shift",
        "flow",
      );
      part.setAttribute("stroke-dasharray", full);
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
  }
  async function complete(button) {
    const board = button.closest(".board");
    if (!board || board.hasAttribute("aria-busy")) return;
    board.setAttribute("aria-busy", "true");
    const row = button.closest(".task-card");
    const app = board.closest(".desktop");
    const item = historyCards.find((c) => String(c[0]) === row.dataset.task);
    const finished = app?.finishedTasks ?? initialDone();
    if (item[5]) item[5].forEach(([id]) => finished.add(String(id)));
    else finished.add(row.dataset.task);
    if (app) app.finishedTasks = finished;
    const current = $('[data-stage="1"]', board),
      done = $('[data-stage="2"]', board);
    const dial = $(".dial", board);
    const total = Number(dial.dataset.total), n = Number(dial.dataset.done);
    const next = $(".arc, circle:not(.earned,.track)", dial);
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, Q.reduced() ? 0 : ms));
    row.classList.add("processing");
    button.innerHTML = i("check", "control");
    Q.iconMotion($("svg", button), true);
    if (item[5]) $(".task-count", row).outerHTML = Q.tally(item[5].length, "task-count", item[5].length);
    await delay(310);
    if (!board.isConnected) return;
    // The row leaves the open list. Keep the remaining rows in view while the gap closes.
    const progress = dial.closest(".board-head");
    for (const label of all(".stage > summary", board)) label.setAttribute("aria-description", `总进度 · 已完成 ${n + 1} / ${total}`);
    dial.dataset.done = n + 1;
    const arc = next.classList.contains("arc");
    const before = arc ? next.getAttribute("stroke-dasharray") : "0 360";
    if (arc) next.setAttribute("stroke-dasharray", 360 * (n + 1) / total + " 360");
    next.classList.add("earned");
    animate(next, [{ strokeDasharray: before }, { strokeDasharray: next.getAttribute("stroke-dasharray") }]);
    board.classList.add("moving");
    const elements = all(".task-card,.stage summary,.quiet-line", board).filter((el) => el !== row && el.offsetHeight);
    const positions = elements.map((el) => el.getBoundingClientRect().top);
    const restoreFocus = row.contains(document.activeElement);
    row.remove();
    done.hidden = false;
    if (n + 1 !== total && !$(".task-card", current)) {
      current.hidden = true;
      // Keep the total in the first visible section as stages empty out.
      if (current.contains(progress)) $(".stage:not([hidden]) summary, .quiet-line", board).lastElementChild.before(progress);
    }
    for (const chip of all(`.waiting-chip[data-id="${item[0]}"]`, board)) chip.remove();
    const doneCount = $(".count", done);
    Q.roll(doneCount, Number(doneCount.textContent) + 1);
    Q.roll($(".count", current), all(".task-card", current).length);
    if (restoreFocus) done.focus({ preventScroll: true });
    for (const [j, el] of elements.entries()) {
      const y = positions[j] - el.getBoundingClientRect().top;
      if (!y) continue;
      animate(el, [{ translate: "0 " + y + "px" }, { translate: "none" }], "step", "ease");
    }
    await delay(Q.ms("step"));
    board.classList.remove("moving");
    if (!board.isConnected) return;
    if (n + 1 === total) celebrate(board);
    board.removeAttribute("aria-busy");
  }
  const tabs = (key) =>
    seg(
      [
        ["board", "任务"],
        ["changes", "改动"],
        ["graph", "提交"],
        ["files", "文件"],
        ["library", "知识"],
        ["group", "设置"],
      ],
      key,
      "tab",
      "项目面板",
    );
  const taskById = (id, finished) => resolve(allCards.find((c) => c[0] === +id) || cards[1], finished);
  const dependencies = [[104, 108], [102, 103]];
  function waitingFor(num, finished) {
    return dependencies.filter(([before, after]) =>
      after === num && taskById(before, finished)[3] !== 2).map(([before]) => before);
  }
  function waitingChip(before, finished, showNumber = false) {
    const name = taskById(before, finished)[1];
    return `<button class="waiting-chip" data-act="task" data-id="${before}" ${Q.tip(name)}>
      ${i("clock", "inline")}<span class="waiting-label">等待</span>
      <span class="waiting-title clip fill">${name}</span>${showNumber ? `<span class="task-id">#${before}</span>` : ""}
    </button>`;
  }
  function links(num, finished, waiting) {
    const rows = [];
    function link(label, id) {
      const [, title, , stage] = taskById(id, finished);
      rows.push(`<button class="task-link line" data-act="task" data-id="${id}">
        <small>${label}</small>${i("stage-" + stages[stage][0], "row")}
        <span class="clip fill">${title}</span><small>#${id}</small>${i("chevron-right", "inline")}</button>`);
    }
    if (cards[1][5].some((c) => c[0] === num)) link("父任务", 104);
    for (const [before, after] of dependencies) {
      if (num === after && !waiting.includes(before)) link("前置", before);
      if (num === before) link("后续", after);
    }
    return rows.length ? `<section class="stack task-sec"><h4>关联任务</h4>${rows.join("")}</section>` : "";
  }
  function related(app) {
    const list = $(".panel-content .task-messages", app);
    if (!list) return;
    const matches = all(".history .message", app).filter((m) =>
      $(`.text [data-act="task"][data-id="${list.dataset.id}"]`, m),
    );
    for (const message of matches.slice(-3)) {
      const row = document.createElement("button");
      row.className = "task-msg stack";
      row.innerHTML = `<span class="line">${Q.esc(message.dataset.name)}<time>${$("time", message).textContent}</time></span>
        <span>${Q.esc($(".text", message).textContent)}</span>`;
      row.addEventListener("click", () => {
        if (app.clientWidth <= 965 && !app.classList.contains("collapsed")) $('[data-act="panel"]', app).click();
        message.scrollIntoView({ block: "center", behavior: Q.reduced() ? "instant" : "smooth" });
        animate($(".message-in", message), [{ background: Q.token("surface-press") }, { background: "transparent" }], "highlight");
      });
      list.append(row);
    }
    if (!matches.length) list.innerHTML = "<small>项目里还没有提到这张卡</small>";
  }
  function taskUsage(num) {
    const use = {
      104: ["126.8k", 5, "24.1k", "95.2k", "7.5k"],
      103: ["38.4k", 2, "6.2k", "29.4k", "2.8k"],
      105: ["76.6k", 1, "6.3k", "69.4k", "860"],
    }[num];
    if (!use) return "";
    const [total, runs, input, cache, output] = use;
    return `<section class="stack task-sec"><h4>用量</h4>
      <div class="task-usage line wrap" title="父任务的用量包含子任务">
        <span><b>${total}</b> token</span><span>${runs} 轮</span>
        <small>输入 ${input} · 缓存 ${cache} · 输出 ${output}</small>
      </div></section>`;
  }
  function taskDetail(id, finished = initialDone()) {
    const [num, title, owner, stage, flag, children] = taskById(id, finished);
    const done = stage === 2;
    const usage = taskUsage(num);
    const waiting = done ? [] : waitingFor(num, finished);
    const { label, tone } = taskState(stage, flag);
    const reason = flag === "受阻" ? `<p class="task-hold-quiet"><span class="task-hold-text">等待旧项目数据的访问权限。</span><span class="task-hold-sep" aria-hidden="true">·</span><time class="task-time task-hold-quiet-meta">09:42</time><span class="task-hold-sep" aria-hidden="true">·</span><button type="button" class="task-hold-link">在对话中查看</button></p>` : "";
    const waits = waiting.map((before) => waitingChip(before, finished, true)).join("");
    return `<div class="detail stack task-detail">
      <div class="spread">${btn(i("back", "inline") + "任务", "back", "", "ghost mini back")}</div>
      <div class="task-meta-line">
        <span class="state-word ${tone}">${label}</span><span class="task-id">#${num}</span>
        <button class="task-owner-line" data-act="profile" data-name="${owner}">
          <span class="clip">${Q.shownName(owner)} · ${Q.team[owner][1]}</span>${av(owner, 24)}</button>
      </div>
      <h2>${title}</h2>
      ${stage === 1 && !flag ? `<p class="task-step"><span class="action">正在编辑 paypal.ts</span></p>` : ""}
      ${reason || waits ? `<div class="task-holds">${reason}${waits ? `<div class="task-waits">${waits}</div>` : ""}</div>` : ""}
      ${
        children
          ? `<section class="stack task-sec"><h4 class="line">子任务${Q.tally(children.filter((c) => c[3] === 2).length, "task-count", children.length)} ${Q.help("子任务", "子任务全部完成后，父任务自动完成。")}</h4>
            <div class="detail-tasks">${children.map((child) => card(child, false, false, finished)).join("")}</div></section>
            <p>从项目里的文件夹找到文档。编辑并保存后可以查看历史记录，恢复时保留现有版本。</p>`
          : `<p>${num === 109 ? "将旧项目中的附件迁入知识库，保留原来的文件名和版本。" : "完成后在项目内回报验证结果。"}</p>`
      }
      ${links(num, finished, waiting)}
      <details class="extra-info"><summary class="line">${i("chevron-right", "inline")}相关消息</summary>
        <div class="task-messages" data-id="${num}"></div></details>
      <details class="extra-info"><summary class="line">${i("chevron-right", "inline")}${usage ? "记录与用量" : "任务记录"}</summary>
        <div class="stack">${usage}
          <small class="task-facts-line">建卡 ${Q.shownName("lead")} 10:15 · ${done ? "完成 14:26" : "更新 14:25"}</small>
        </div></details>
      <div class="task-actions spread wrap">
        ${btn("引用", "cite", "hash", "", `data-id="${num}"`)}
        ${children ? "" :
          btn(done ? "重新打开" : "完成", "taskStatus", done ? "retry" : "check", "ghost task-status", `data-id="${num}"`)}
      </div>
    </div>`;
  }
  function taskStatus(app, id) {
    const finished = app.finishedTasks ??= initialDone();
    if (!finished.delete(id)) finished.add(id);
    const body = $(".panel-content", app);
    const top = body.scrollTop;
    body.innerHTML = taskDetail(id, finished);
    related(app);
    body.scrollTop = top;
    body.refreshEdges?.();
    const action = $('[data-act="taskStatus"]', body);
    action.focus({ preventScroll: true });
    Q.iconMotion($("svg", action), true);
  }
  Object.assign(Q, { stages, cards, card, ring, board, lastSet, celebrate, complete, tabs, taskDetail, related, finishedWindow, bindFinished, taskStatus, taskState, currentTasks });
})();
