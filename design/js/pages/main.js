(() => {
  const { av, i, tool, btn, team, esc, metrics, activity } = Q;
  // Clip by grapheme first, then by available width. Keep the identifier intact.
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  function ref(id = 104, title = "知识库支持浏览、编辑和恢复版本") {
    const text = title.trim().replace(/\s+/g, " ");
    let short = "";
    let count = 0;
    for (const { segment } of graphemes.segment(text)) {
      if (++count > 20) break;
      short += segment;
    }
    if (short.length < text.length) {
      if (/[a-z]/i.test(text[short.length])) short = short.replace(/\s+[a-z]{1,6}$/i, "");
      short = short.trimEnd() + "…";
    }
    return `<button class="task-ref" data-act="task" data-id="${id}" ${Q.tip(`#${id} ${title}`)}>
      <span>#${id}</span> ${short ? `<span class="clip">${esc(short)}</span>` : ""}</button>`;
  }
  const quote = (text) => `<div class="quote line">${i("reply", "inline")}<span class="clip">${text}</span></div>`;
  // earlier: a boss message with a later one below it (its receipt line keeps no readers)
  function message(name, body, time = "14:26", extra = "", source = "", earlier = false) {
    const own = !source && name === "boss";
    const sender = source
      ? `<button class="relay-origin" data-act="group" data-group="${esc(source)}" aria-label="打开来源项目 ${esc(source)}" ${Q.tip("来自 " + source)}>
          ${Q.groupIcon(source)}<span class="relay-badge">${i("link", "inline")}</span></button>`
      : own ? "" : av(name, 36);
    const actions = `<div class="actions line">${tool("reply", "回复", "reply", "mini")}${Q.actions("消息操作", [
      ["复制正文", "copy", "copy", "C"],
      ...(extra.includes("sheet") ? [["存入知识库", "save", "library", "S"]] : []),
    ], true)}</div>`;
    return `<article class="message ${own ? "own" : ""}${own && earlier ? " earlier" : ""}" data-name="${name}">
      ${sender}<div class="message-in">
      ${own ? "" : `<div class="by line"><b>${esc(Q.shownName(name))}</b><small class="clip${source ? "" : " sender-role"}">${source ? "来自 " + esc(source) : team[name][1]}</small><time>${time}</time>${actions}</div>`}
      ${own ? '<div class="own-row"><div class="own-content">' : ""}
      <div class="text">${body}</div>${extra}
      ${own ? `</div>${av("you", 34)}</div>` : ""}
      ${own ? `<div class="receipt line">${actions}<time>${time}</time>${av("lead", 16)}<span class="seen">已读</span></div>` : ""}</div>
    </article>`;
  }
  const sheet = () => `<button class="sheet" data-act="art" aria-label="预览附件 四季布偶.svg">
    <span class="cast">${["director", "hare", "hedgehog", "fox", "seal"].map((n) => av(n, 61)).join("")}</span>
    <span class="line meta">${i("image", "row")}<span class="filename">四季布偶.svg</span><span class="fill"></span>82 KB</span>
  </button>`;
  const steps = (run = Q.runs.mira, live = true) => `<details class="steps">
    <summary class="line meta">${live ? `<span class="rhythm line">${i("steps", "row")}进行中</span>` : i("steps", "row")}
      <span><span data-steps>${run.steps}</span> 步</span>${i("chevron-right", "inline")}
    </summary>
    <div class="stack">
      <div class="line wrap">${metrics(run, false)}${run.files.length ? `<span class="steps-files meta">${run.files.length} 个文件</span>` : ""}</div>
      ${run.files.length ? `<small class="step-files">${esc(run.files.join(" · "))}</small>` : ""}
      ${run.recent.map(activity).join("")}</div></details>`;
  const requests = [
    {
      question: "同名附件存入知识库时，怎么处理？",
      context: "建议保留两份，避免把不同成员的同名文件当成同一份。资料浏览和编辑可以先上线。",
      choices: ["保留两份，自动编号", "覆盖并保留旧版本"],
      recommended: 0,
    },
    {
      question: "需要把旧项目的附件一起迁入知识库吗？",
      context: "建议先迁移最近一个月的附件，确认文件能正常打开后，再处理更早的记录。",
      choices: ["先迁移最近一个月", "迁移全部附件", "只保存新附件"],
      recommended: 0,
    },
    {
      question: "迁入的附件放在哪个文件夹？",
      choices: [],
    },
  ];
  function answerSummary(index, label) {
    const { question, context, choices, recommended, en } = requests[index];
    return `<details class="decision answered" data-state="answered" data-request="${index}">
      <summary><span class="decision-done" role="status">
        <span class="decision-done-icon">${i("done", "row")}</span>
        <span class="decision-done-copy">
          <span class="decision-done-q clip">${esc(question)}</span>
          <span class="decision-done-sep" aria-hidden="true">·</span>
          <span class="decision-done-a clip">${esc(label)}</span>
        </span>
      </span>${i("chevron-right", "inline")}</summary>
      <div class="decision-body answer-body"><h3>${esc(question)}</h3>${context ? `<p>${context}</p>` : ""}
      ${choices.length ? `<ol class="answer-options" type="A">${choices.map((c, j) => `<li>${c}${j === recommended ? `<small>${en ? "Recommended" : "推荐"}</small>` : ""}</li>`).join("")}</ol>` : ""}
      <div class="answer-given"><small>${en ? "Your answer" : "你的答复"}</small><p>${esc(label)}</p></div></div></details>`;
  }
  function decision(state = "open", index = 0, label) {
    const { question, context, choices, recommended, en } = requests[index];
    if (state === "answered") return answerSummary(index, label ?? choices[0]);
    const prompt = choices.length ? (en ? "Or write your own answer" : "或写下其他答复") : (en ? "Your answer" : "你的答复");
    const waiting = en ? "Waiting for you" : "等你";
    const key = Q.modifier === "Meta" ? "⌘" : "Ctrl";
    return `<section class="decision open decision-stack" data-state="open" data-request="${index}" tabindex="-1" aria-label="${waiting}">
      <div class="decision-heading"><span class="decision-status">${i("beacon", "row")}${waiting}</span></div>
      <h3>${esc(question)}</h3>
      ${context ? `<div class="decision-body"><p>${context}</p></div>` : ""}
      <div class="decision-answers">
      ${choices.length ? `<div class="choices" role="radiogroup" aria-label="${en ? "Options" : "选项"}">${choices.map((c, j) =>
        `<button class="choice" data-act="choose" data-choice="${j}" role="radio" aria-checked="false" tabindex="${j ? -1 : 0}">
          <span class="radio-dot" aria-hidden="true"></span>
          <span class="choice-letter">${String.fromCharCode(65 + j)}</span><span class="choice-label">${c}</span>
          ${j === recommended ? `<small>${en ? "Recommended" : "推荐"}</small>` : ""}</button>`,
      ).join("")}</div>` : ""}
      <div class="decision-foot">
        <label class="decision-entry">
          <textarea class="decision-reply" rows="1" aria-label="${prompt}" placeholder="${prompt}"></textarea>
        </label>
        ${btn(en ? "Confirm answer" : "确认答复", "answer", "", "primary", `disabled ${Q.tip(en ? `Confirm with ${key} + Enter` : `${key} + Enter 确认`)}`)}
      </div></div>
    </section>`;
  }
  const pin = () => `<button hidden class="pin line" data-act="question"></button>
    <div popover="auto" class="decision-list" role="group" aria-label="待你决定"></div>`;
  function bindDecisions(app) {
    const { $, all } = Q;
    const button = $(".pin", app);
    if (!button) return;
    const history = $(".history", app), list = $(".decision-list", app);
    let pending = [];
    const place = () => {
      const r = button.getBoundingClientRect();
      list.style.top = r.bottom + 6 + "px";
      list.style.right = Math.max(8, innerWidth - r.right) + "px";
      list.style.maxHeight = Math.max(70, innerHeight - r.bottom - 20) + "px";
    };
    const visibility = () => {
      if (pending.length === 1) {
        const r = pending[0].getBoundingClientRect(), h = history.getBoundingClientRect();
        button.hidden = r.top < h.bottom && r.bottom > h.top;
      }
      if (list.matches(":popover-open")) place();
    };
    app.refreshDecisions = () => {
      list.hidePopover();
      pending = all(".decision.open", history);
      const n = pending.length;
      const count = $(".inbox .counter", app);
      if (count) {
        count.textContent = n;
        count.hidden = !n;
        count.parentElement.classList.toggle("has-pending", n > 0);
      }
      button.hidden = !n;
      if (!n) return;
      const subject = $("h3", pending[0]).textContent;
      button.classList.toggle("multiple", n > 1);
      button.innerHTML = i("beacon", "row") + (n > 1
        ? `<span class="clip">待你决定</span><b class="pill count">${n}</b>${i("chevron-down", "inline")}`
        : `<span class="clip">待你决定</span>${i("arrow-right", "inline")}`);
      button.title = n > 1 ? `待你决定 · ${n} 条` : "待你决定 · " + subject;
      button.setAttribute("aria-label", button.title);
      button.popoverTargetElement = n > 1 ? list : null;
      if (n > 1) button.setAttribute("aria-expanded", "false");
      else button.removeAttribute("aria-expanded");
      list.innerHTML = pending.map((card, j) =>
        `<button class="line" data-act="question" data-index="${j}"><span class="clip fill">${esc($("h3", card).textContent)}</span><time>${$("time", card.closest(".message")).textContent}</time></button>`,
      ).join("");
      visibility();
    };
    list.addEventListener("toggle", () => {
      if (pending.length > 1) button.setAttribute("aria-expanded", String(list.matches(":popover-open")));
      if (list.matches(":popover-open")) $("button", list).focus({ preventScroll: true });
    });
    list.addEventListener("keydown", (event) => {
      const { key } = event;
      if (key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        list.hidePopover();
        button.focus({ preventScroll: true });
        return;
      }
      const items = all("button", list);
      const current = items.indexOf(document.activeElement);
      const next = { ArrowUp: current - 1, ArrowDown: current + 1, Home: 0, End: items.length - 1 }[key];
      if (!Number.isInteger(next)) return;
      event.preventDefault();
      items[(next + items.length) % items.length].focus();
    });
    app.jumpToDecision = (index) => {
      if (index === undefined && pending.length > 1) {
        place();
        return;
      }
      const card = pending[index ?? 0];
      list.hidePopover();
      if (!card) return;
      if (app.clientWidth <= 760 && !app.classList.contains("collapsed")) $('[data-act="panel"]', app).click();
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: "center", behavior: Q.reduced() ? "instant" : "smooth" });
      Q.iconMotion($(".ic-beacon", card), true);
    };
    history.addEventListener("scroll", visibility);
    app.checkPin = visibility;
    app.refreshDecisions();
  }
  // Dates and actionable failures bound runs of informational events.
  // icon "day" is the date line; a wake-up is "clock"
  function system(text, icon = "bell", detail = text, failed = false) {
    if (icon === "day") return `<div class="notice day">${esc(text)}</div>`;
    const label = failed ? `${esc(text)} <span class="alert">本轮失败</span>` : esc(text);
    const controls = failed ? `<div class="event-actions line"><button data-act="log">看日志</button><button data-act="retryRun">重试</button></div>` : "";
    return `<div class="event-line${failed ? " run-notice" : ""}">
      <button class="event-text" ${Q.tip(detail)}>${i(icon, "inline")}<span class="clip">${label}</span></button>${controls}
    </div>`;
  }
  function events(items) {
    const result = [], pending = [];
    function flush() {
      if (!pending.length) return;
      const rows = pending.join("");
      result.push(pending.length === 1 ? rows : `<details class="event-group">
        <summary class="event-text">${i("bell", "inline")}<span>${pending.length} 条动态</span>${i("chevron-right", "inline")}</summary>
        ${rows}</details>`);
      pending.length = 0;
    }
    for (const args of items) {
      const row = system(...args);
      if (args[1] === "day" || args[3]) {
        flush();
        result.push(row);
      } else pending.push(row);
    }
    flush();
    return result.join("");
  }
  function activityChat() {
    return `<div class="history"><div class="stream">
      ${message("lead", `${ref(104, "知识库支持浏览、编辑、按文件夹整理和恢复历史版本")} 已经可以试用。${ref(108, "Sync library files across paired computers")} 还在验证。`, "14:12")}
      ${system("kai 继续 #103", "clock", "14:13 定时唤醒 · kai 继续 #103，复查两台电脑上的资料版本。")}
      ${message("iris", "附件已存好。我在另一台电脑上也打开了原图。", "14:17")}
      ${events([
        ["lead 邀请 otto 加入项目", "recruit"],
        ["iris 更新了知识库「尺寸说明」", "file", "iris 更新了知识库「尺寸说明」 · 补充了窄版海报的留白和导出尺寸。"],
        ["mira 等待的任务 #103 已完成", "tasks"],
        ["kai", "warning", "kai 本轮失败 · 连接中断，未收到服务器响应。已保留历史消息和文件改动。", true],
      ])}
      ${message("lead", `先核对 ${ref(103, "恢复指定版本")} 的结果，再继续同步。`, "14:25")}
    </div></div>`;
  }
  const conversations = {
    海报与插画: ["海报的窄版也导出一份。", "窄版的标题已经改成两行，头像留白也调整好了。"],
    桌面自动化: ["把这两天的运行记录整理一下。", "昨天有两次重试，今天的四轮都跑完了。"],
    设计资料: ["把尺寸说明和导出图放在一起。", "尺寸说明已经和示例图存进设计文件夹。"],
    周末读书会: ["这周读到哪一章？", "这周读第三章，周六下午讨论。"],
    轻舟工作室: ["MacBook 上能打开那张图吗？", "可以，刚刚打开了这份附件。"],
  };
  function chat(page, group, answers) {
    if (Object.hasOwn(Q.mediaPages, page)) return Q.mediaHistory();
    if (conversations[group]) {
      const [request, response] = conversations[group];
      return `<div class="history"><div class="stream">${system("今天 · 14:20", "day")}${message("boss", request, "14:20")}${message("lead", response, "14:21", group === "轻舟工作室" ? sheet() : "")}</div></div>`;
    }
    if (page === "relay") return `<div class="history"><div class="stream">
      ${message("lead", "插画组已确认新版头像的导出尺寸。", "14:12")}
      ${message("lead", "窄版海报和原图都已存入知识库，可以交给负责人复查了。", "14:18", "", "海报与插画")}
      ${message("mira", "我核对一下窄版在小窗口里的显示。", "14:20", steps())}
    </div></div>`;
    if (page === "activity") return activityChat();
    const ask = page === "decision" || page === "decisionQueue";
    const request = (index) => decision(answers?.has(index) ? "answered" : "open", index, answers?.get(index));
    return `<div class="history"><div class="stream">
      ${system("今天 · 14:10", "day")}
      ${system("kai 继续 #103", "clock", "14:11 定时唤醒 · 复查两台电脑上的资料版本。")}
      ${message("lead", `知识库已经能浏览和编辑。${ref()} 还差附件存入和版本恢复，我让 @mira 和 @kai 分别验证。`, "14:12")}
      ${message("boss", "拿一份真实的附件走一遍，看看换台电脑能不能打开。", "14:14", "", "", page !== "story")}
      ${message("iris", "新版头像和导出尺寸都在这里。", "14:17", `<div class="attachment">${sheet()}</div>`)}
      ${page === "story" ? "" : system("Mira 将「四季布偶.svg」存入知识库", "file")}
      ${
        page === "story"
          ? ""
          : message(
              "mira",
              `在 MacBook 上打开了 ${btn("四季布偶.svg", "libraryDoc", "", "ref")}，校验值一致。原消息里的附件也还在。`,
              "14:21",
              steps(
                {
                  ...Q.runs.mira,
                  steps: 12,
                  tokens: [6280, 63100, 6320, 860],
                  seconds: 225,
                  files: page === "expandedNine" ? [] : ["api.ts", "library.css"],
                  recent: [
                    ["search", "查看", "api.ts"],
                    page === "expandedNine" ? ["search", "查看", "library.css"] : ["edit", "编辑", "library.css"],
                    ["terminal", "运行", "pnpm test library"],
                  ],
                },
                false,
              ),
            )
      }
      ${page === "story" ? "" : message("boss", `@kai 再试一下恢复旧版本，确认两台电脑都能看到。`, "14:23")}
      ${page === "story" ? "" : message("kai", `恢复后会新增一个版本，原记录都在。我正用 ${btn("四季布偶.svg", "libraryDoc", "", "ref")} 验证 ${ref(103, "恢复指定版本")} 的同步结果。`, "14:25", steps(Q.runs.kai))}
      ${page === "expandedNine" ? message("stella", "正在核对小窗口里的成员卡。", "14:26", steps(Q.runs.stella)) : ""}
      ${ask ? message("lead", request(0), "14:28") : ""}
      ${page === "decisionQueue" ? message("lead", request(1), "14:32") : ""}
      ${page === "answered" ? message("lead", decision("answered"), "14:28") : ""}
    </div></div>`;
  }
  const picker = (roster = Q.roster()) =>
    `<div class="picker"><div class="picker-head">提及成员</div><div class="picker-list">${roster
      .map(
        ([n], j) =>
          `<button class="picker-item ${j ? "" : "hover"}" data-act="mention" data-name="${n}">${av(n, 24)}<b>${Q.shownName(n)}</b><small class="picker-role">${team[n][1]}</small></button>`,
      )
      .join("")}</div></div>`;
  const fileChip = () =>
    `<span class="line file-chip">${i("image", "row")}四季布偶.svg ${tool("close", "移除附件", "remove", "mini")}</span>`;
  function composer(state = "empty") {
    const draft =
      {
        path: "请看这个视频 C:/Projects/quattro/assets/preview.mp4",
        typing: "@mira 远程打开也试一下。",
        multi: "@kai 恢复版本后再检查这两项。\n1. 原来的文件还在\n2. 两台电脑上都能看到",
        sending: "等两边都跑完就发版。",
        mention: "@",
        error: "发一下最新结果。",
      }[state] || "";
    const off = state === "disabled",
      pending = state === "sending",
      attached = state === "attached";
    return `<div class="composer" data-compose="${state}">
      <div class="staged line">${attached ? fileChip() : ""}</div>
      <textarea rows="1" aria-label="消息" placeholder="${off ? "正在重新连接…" : "发消息"}" ${off || pending ? "disabled" : ""}>${esc(draft)}</textarea>
      <div class="composer-tools">${tool("attach", "添加附件", "attach", "", off || pending ? "disabled" : "")}${tool("at", "提及成员，默认发给负责人", "at", "", off || pending ? "disabled" : "")}
      <span class="composer-gap"></span><span class="composer-target clip">${pending ? "发送中" : state === "error" ? "发送失败" : state === "mention" ? "" : draft ? "发给 " + Q.shownName(draft.match(/@(\w+)/)?.[1] || "lead") : ""}</span>
      ${tool(state === "error" ? "retry" : "send", state === "error" ? "重试" : "发送", "send", draft || attached ? "send primary" : "send", off || pending || (!draft && !attached) ? "disabled" : "")}</div>
      ${state === "mention" ? picker() : ""}
    </div>`;
  }
  Object.assign(Q, {
    ref,
    message,
    sheet,
    steps,
    decision,
    pin,
    requests,
    answerSummary,
    bindDecisions,
    system,
    events,
    chat,
    picker,
    fileChip,
    composer,
  });
})();
