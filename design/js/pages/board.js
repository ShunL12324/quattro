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
  const archive = [
    "远程电脑配对", "群内搜索", "粘贴文件路径", "引用任务卡", "资料版本记录",
    "保留成员草稿", "恢复聊天位置", "分页加载消息", "合并改动预览", "切换深浅主题",
    "简体中文界面", "下载远程附件", "窗口缩放", "查看工具调用", "用量明细",
    "任务依赖", "展示引擎状态", "成员头像", "添加成员", "创建第一个群",
  ].map((title, j) => [96 - j, title, ["mira", "otto", "kai", "iris"][j % 4], 2]);
  const historyCards = [...cards, ...archive];
  const allCards = [...historyCards, ...cards[1][5]];
  const initialDone = () => new Set(allCards.filter((c) => c[3] === 2).map((c) => String(c[0])));
  const pageSize = 10;
  function card([id, title, name, stage, flag, children], canFinish = false) {
    const label = flag === "受阻" ? "bad" : flag === "待你决定" ? "need" : "";
    const done = stage === 2;
    const symbol = i(done ? "check" : "stage-" + stages[stage][0], done ? 18 : 21);
    const remaining = children?.filter((c) => c[3] !== 2).length;
    const finish = canFinish === true && !flag && stage === 1 && (!children || remaining === 1);
    const action = (html, text) =>
      `<button class="task-state" data-act="complete" title="演示完成 · ${text}" aria-label="演示完成 · ${text}">${html}</button>`;
    return `<article class="task-card ${done ? "done" : ""}" data-task="${id}">
      ${finish && !children ? action(symbol, title) : `<span class="task-state" title="${stages[stage][1]}">${symbol}</span>`}
      <button class="task-body stack" data-act="task" data-id="${id}" ${Q.tip(`#${id}  ${title} · ${name}`)}>
        <span class="task-title">${title}</span>
        <span class="line meta">
          ${av(name, 19)}${name}
          ${flag ? `<span class="tag ${label}">${i(label === "bad" ? "stage-blocked" : label ? "beacon" : "clock", 13)}${flag}</span>` : ""}
          <span class="fill"></span>
          ${children ? `<span class="task-count">${children.length - remaining} / ${children.length}</span>` : ""}
          <span class="task-id">#${id}</span>
        </span>
      </button>
      ${
        finish && id === 105
          ? `<div class="verify-task spread"><small>验证附件可用性</small>${btn("开始验证", "verifyTask", "", "mini primary")}</div>`
          : children && !done
            ? `<div class="subtasks">${children.filter((child) => child[3] !== 2)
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
    const unblocked = id === 108 && resolve(cards[1], finished)[3] === 2;
    return [id, title, owner, done ? 2 : stage === 2 ? 1 : stage, done || unblocked ? "" : flag, kids];
  };
  function moreButton(n) {
    return n > 0 ? btn(`再看 ${Math.min(pageSize, n)} 项`, "moreTasks", "", "ghost task-more") : "";
  }
  function moreTasks(b) {
    const app = b.closest(".desktop");
    const start = b.parentElement.querySelectorAll(".task-card").length;
    const finished = app.finishedTasks ?? initialDone();
    const done = historyCards.map((c) => resolve(c, finished)).filter((c) => c[3] === 2);
    const rows = done.slice(start, start + pageSize);
    app.doneShown = start + rows.length;
    const list = b.parentElement;
    b.outerHTML = rows.map((c) => card(c)).join("") + moreButton(done.length - app.doneShown);
    const added = all(".task-card", list).slice(start);
    Q.cascade(added.slice(0, 5));
    added[0]?.querySelector("button").focus({ preventScroll: true });
  }
  function board(expanded = false, finished = initialDone(), shown = 0) {
    const items = (shown ? historyCards : cards).map((c) => resolve(c, finished));
    const n = items.filter((c) => c[3] === 2).length;
    const order = [1, 0, 2];
    const first = order.find((j) => items.some((c) => c[3] === j));
    const progress = `<span class="board-head line"><small aria-live="polite"><span class="total">${n}</span> / ${items.length} 完成</small>${ring(items.length, n)}</span>`;
    return `<section class="board">
      ${order
        .map((j) => {
          const list = items.filter((c) => c[3] === j);
          const visible = j === 2 && shown ? list.slice(0, shown) : list;
          return `<details class="stage" data-stage="${j}" ${j === 1 || expanded ? "open" : ""} ${list.length ? "" : "hidden"}>
        <summary class="line section-title"><b>${stages[j][1]}</b><span class="count">${list.length}</span>${j === first ? progress : ""}${i("chevron-right", 14)}</summary>
        <div class="stack">${visible.map((c) => card(c, true)).join("")}${moreButton(list.length - visible.length)}</div></details>`;
        })
        .join("")}</section>`;
  }

  const lastSet = () => new Set([...initialDone(), "103", "109", "108"]);
  function celebrate(board) {
    const head = $(".board-head", board);
    board.prepend(head);
    const title = $("small", head);
    title.textContent = "全部完成";
    Q.arrive(title);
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
    $('[data-stage="2"]', board).open = true;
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
    button.innerHTML = i("check", 18);
    Q.iconMotion($("svg", button), true);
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
    const theta = ((n + 0.5) * Math.PI * 2) / total;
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
    dial.dataset.done = n + 1;
    const arc = next.classList.contains("arc");
    const before = arc ? next.getAttribute("stroke-dasharray") : "0 360";
    if (arc) next.setAttribute("stroke-dasharray", 360 * (n + 1) / total + " 360");
    next.classList.add("earned");
    Q.roll($(".total", board), n + 1);
    animate(next, [{ strokeDasharray: before }, { strokeDasharray: next.getAttribute("stroke-dasharray") }]);
    animate(dial, [{ scale: "1" }, { scale: "1.12" }, { scale: "1" }], "step", "settle");
    board.classList.add("moving");
    const elements = all(".task-card,.stage summary", board).filter((el) => el.offsetHeight);
    const positions = elements.map((el) => el.getBoundingClientRect().top);
    const wasOpen = done.open;
    done.open = true;
    done.hidden = false;
    $(".stack", done).prepend(row);
    if (n + 1 !== total && !$(".task-card", current)) {
      current.hidden = true;
      // Keep the total in the first visible section as stages empty out.
      const progress = $(".board-head", current);
      if (progress) $(".stage:not([hidden]) summary", board).lastElementChild.before(progress);
    }
    row.className = "task-card done landing";
    $(".task-state", row).outerHTML = `<span class="task-state">${i("check", 18)}</span>`;
    if (item[5]) $('[data-task="108"] .tag', board)?.remove();
    Q.roll($(".count", done), n + 1);
    Q.roll($(".count", current), all(".task-card", current).length);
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
    if (n + 1 === total) celebrate(board);
    board.removeAttribute("aria-busy");
  }
  const tabs = (key) =>
    seg(
      [
        ["board", "任务"],
        ["changes", "改动"],
        ["files", "文件"],
        ["library", "资料"],
        ["group", "群设置"],
      ],
      key,
      "tab",
      "群面板",
    );
  const taskById = (id, finished) => resolve(allCards.find((c) => c[0] === +id) || cards[1], finished);
  const dependencies = [[104, 108], [102, 103]];
  function links(num, finished) {
    const rows = [];
    function link(label, id) {
      const [, title, , stage] = taskById(id, finished);
      rows.push(`<button class="task-link line" data-act="task" data-id="${id}">
        <small>${label}</small>${i("stage-" + stages[stage][0], 16)}
        <span class="clip fill">${title}</span><small>#${id}</small>${i("chevron-right", 14)}</button>`);
    }
    if (cards[1][5].some((c) => c[0] === num)) link("父任务", 104);
    for (const [before, after] of dependencies) {
      if (num === after) link("前置", before);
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
    if (!matches.length) list.innerHTML = "<small>群里还没有提到这张卡</small>";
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
    return `<div class="detail stack task-detail">
      <div class="spread">${btn("任务", "back", "reply", "ghost mini back")}<small>#${num}</small></div>
      <h2>${title}</h2>
      <div class="line">${av(owner, 24)}${owner}${QEngines.engineMark(Q.team[owner][2], { size: 12 })}<span class="fill"></span>
        <span class="line ${done ? "ok" : ""}">${i("stage-" + stages[stage][0], 16)}${stages[stage][1]}</span>${flag || ""}</div>
      ${
        children
          ? `<p>从群里的文件夹找到文档。编辑并保存后可以查看历史记录，恢复时保留现有版本。</p>
            <section class="stack task-sec"><h4 class="line">子任务 · ${children.filter((c) => c[3] === 2).length} / ${children.length} ${Q.help("子任务", "子任务全部完成后，父任务自动完成。")}</h4>
            <div class="detail-tasks">${children.map(card).join("")}</div></section>`
          : `<p>${flag === "受阻" ? "等待旧群数据的访问权限。" : "完成后在群内回报验证结果。"}</p>`
      }
      ${links(num, finished)}
      <details class="extra-info"><summary class="line">${i("chevron-right", 14)}相关消息</summary>
        <div class="task-messages" data-id="${num}"></div></details>
      <details class="extra-info"><summary class="line">${i("chevron-right", 14)}${usage ? "记录与用量" : "任务记录"}</summary>
        <div class="stack">${usage}
      <dl class="task-facts"><dt>建卡</dt><dd>lead · 10:15</dd>
        <dt>${done ? "完成" : "更新"}</dt><dd>${done ? "14:26" : "14:25"}</dd></dl></div></details>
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
  Object.assign(Q, { stages, cards, card, ring, board, lastSet, celebrate, complete, tabs, taskDetail, related, moreTasks, taskStatus });
})();
