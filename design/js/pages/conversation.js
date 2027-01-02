// A slice of the Shop project at the same scale as the app. Use ?locale=en or zh-CN.
(() => {
  const { $, all, av, esc, i, actions, tip } = Q;
  const en = Q.prefs.locale === "en";
  const text = (english, chinese) => en ? english : chinese;
  const project = text("Shop", "商店");
  const main = text("Main thread", "主线");
  const question = text("Who pays the fee when an order is refunded?", "订单退款时，手续费由谁承担？");
  const expired = text("Sign-in for Antigravity has expired", "Antigravity 登录已过期");
  const more = text("More", "更多");
  const refund = Q.requests.push({
    en, question, recommended: 0,
    context: text("The bank keeps 0.30 each time.", "银行每次会收取 0.30 元。"),
    choices: [text("The shop pays it", "商店承担"), text("Take it off the refund", "从退款中扣除")],
  }) - 1;
  const stockCheck = Q.requests.push({
    en,
    question: text("When should the weekly stock check run?", "每周什么时候清点库存？"),
    context: text("The warehouse closes at 6 pm on Fridays.", "仓库每周五下午六点下班。"),
    choices: [],
  }) - 1;
  const states = {
    ask: ["beacon", text("Waiting for you", "等你")],
    mention: ["at", text("Waiting for you", "等你")],
    failed: ["error", text("Failed", "失败")],
    blocked: ["stage-blocked", text("Blocked", "受阻")],
    working: ["", text("Working", "在做")],
  };
  const threads = [
    { title: main, preview: text("6 at work", "6 人在做") },
    {
      title: text("Checkout on one page", "在一个页面完成结账"),
      origin: { thread: 0, message: "checkout" },
      preview: question, state: "ask", time: text("7 min", "7 分钟"),
    },
    {
      title: text("What do people search for and not find?", "顾客找不到什么商品？"),
      origin: { thread: 5, message: null },
      preview: expired, state: "failed", time: text("3 hr", "3 小时"),
    },
    {
      title: text("Returns by post", "邮寄退货"),
      preview: text("The new return labels are ready to try.", "新的退货单可以试用了。"),
      state: "mention", time: text("4 hr", "4 小时"),
    },
    {
      title: text("Product pages load slowly", "商品页面打开太慢"),
      preview: text("Bo is measuring the page on a phone.", "Bo 在手机上测量页面速度。"),
      state: "working", time: text("2 min", "2 分钟"),
    },
    {
      title: text("Search feels slow", "搜索响应有些慢"),
      preview: text("Hao got it down to 180 ms.", "Hao 把响应时间降到了 180 毫秒。"),
      state: "working", time: text("9 min", "9 分钟"),
    },
    {
      title: text("Mails about late parcels", "包裹延误通知"),
      preview: text("The parcel service has no tracking data yet.", "承运商还没有提供物流记录。"),
      state: "blocked", time: text("1 hr", "1 小时"),
    },
    {
      title: text("Shop in Dutch and German", "商店的荷兰语和德语版"),
      preview: text("The cart is done. Help pages come next.", "购物车已经翻译好，接下来是帮助页面。"),
      time: text("4 hr", "4 小时"),
    },
    {
      title: text("Prices with tax", "含税价格"),
      preview: text("Both prices show in the cart.", "购物车里两种价格都会显示。"),
      result: true, time: "09:09",
    },
  ];

  function row(n, active, answer, tells) {
    const { title, preview, state, time, result } = n === 1 && answer
      ? { ...threads[n], state: "working", preview: answer }
      : threads[n];
    const current = n === active ? 'aria-current="page"' : "";
    const [icon, label] = states[state] || [];
    const indicator = label
      ? `<span class="thread-indicator${icon ? "" : " work-dot"}" role="img" aria-label="${label}" ${tip(label)}>${i(icon, "inline")}</span>`
      : "";
    return `<button class="nav-row thread-entry${tells ? " tells" : ""}${result ? " unread" : ""}" data-thread="${n}" data-state="${state || "idle"}" ${current}>
      <span class="thread-subject">${result ? i("check", "inline") : ""}<span class="clip fill" ${tip(title)}>${title}</span>${indicator}<time>${time}</time></span>
      <span class="thread-preview"><span class="clip fill" ${tip(preview)}>${esc(preview)}</span></span>
    </button>`;
  }

  function threadList(active, answer) {
    const group = (label, ids, tells) => `<section class="thread-example-group">
      <h3>${label}</h3>${ids.map((n) => row(n, active, answer, tells)).join("")}</section>`;
    return `<nav class="thread-example-list" aria-label="${project}">
      <div class="line thread-example-project"><span class="clip fill">${project}</span>
        <button class="tool mini" aria-label="${text("New thread", "新的 thread")}">${i("plus")}</button>
      </div>
      <button class="nav-row thread-example-main" data-thread="0" ${active === 0 ? 'aria-current="page"' : ""}>
        ${i("grid", "control")}<span class="stack">${main}<small>${threads[0].preview}</small></span>
      </button>
      <div class="thread-example-scroll">
        ${group(text("Need you", "需要你"), answer ? [2, 3] : [1, 2, 3], true)}
        ${group(text("New result", "新结果"), [8], true)}
        ${group(text("In progress", "进行中"), answer ? [1, 4, 5] : [4, 5])}
        ${group(text("Quiet", "休息中"), [6, 7])}
        <button class="quiet-line">${text("Closed", "已关闭")}<small>3</small><span class="fill"></span>${i("chevron-right", "inline")}</button>
      </div>
    </nav>`;
  }

  function heading(n, answer, local) {
    const { title, origin } = threads[n];
    const search = text("Search in this chat", "在当前聊天中搜索");
    const keys = Q.modifier === "Meta" ? "⌘ F" : "Ctrl F";
    const items = [
      [search, "exampleFind", "search", "F", true],
      ...(local ? [[text("Open working folder", "打开工作目录"), "exampleFolder", "folder-open", "O"]] : []),
      ...(origin ? [[
        origin.message === null ? text("Go to original chat", "返回原对话") : text("Go to original message", "跳到原消息"),
        "exampleOrigin", "arrow-right",
      ]] : []),
      ...(n ? [
        [text("Start a thread from this chat", "从这段聊天新建 thread"), "exampleFork", "branch", "B"],
        [text("Rename", "重命名"), "exampleRename", "edit", "F2"],
        [text("Close thread", "关闭 thread"), "exampleClose", "done"],
      ] : []),
    ];
    return `<header class="group-head"><div class="heading-in">
      <h2 class="conversation-title"><span class="clip" ${tip(title)}>${title}</span>
        <button popovertarget="thread-list" aria-label="${project} · ${title}" aria-expanded="false">
          <span class="clip">${title}</span>${i("chevron-down", "inline")}
        </button>
      </h2>
      ${items.length === 1
        ? `<button class="tool mini" aria-label="${search}" ${tip(search + " · " + keys)}>${i("search")}</button>`
        : actions(more, items, true)}
      <button class="tool mini" aria-label="${text("Show panel", "显示右栏")}">${i("panel")}</button>
      <div class="thread-pop" id="thread-list" popover="auto" tabindex="-1">${threadList(n, answer)}</div>
    </div></header>`;
  }

  const sender = (face, name, role, time, body) => `<article class="message">
    ${av(face, 28, name + " · " + role)}<div class="message-in">
      <div class="by line"><b>${name}</b><small class="sender-role">· ${role}</small><time>${time}</time></div>
      ${body}
    </div></article>`;

  function failure(active, trying = false) {
    const task = text("Send order mails again after the mail server was away", "邮件服务器恢复后重发订单邮件");
    const retry = text("Retry", "重试");
    const log = text("Open log", "打开日志");
    const give = text("Give to someone else", "交给其他人");
    const duration = text("Failed after 16m", "运行 16 分钟后失败");
    const instruction = text("Sign in again before retrying.", "请重新登录后再重试。");
    const state = trying ? text("Trying again", "再次尝试中") : states.failed[1];
    const actionable = active && !trying;
    const menu = actions(more, [
      ...(actionable ? [[retry, "exampleRetry", "retry"], [give, "exampleGive", "people"]] : []),
      [log, "exampleLog", "run"],
      [text("Copy error", "复制错误信息"), "copy", "copy", "C"],
    ], true);
    const who = `<span>Dawei · ${text("Mail", "邮件")}</span>`;
    const context = active ? `<button class="example-task line" data-act="exampleTask" ${tip("#49 " + task)}>
      <span class="clip">${task}</span>${i("chevron-right", "inline")}</button>` : `<span class="clip">${threads[2].title}</span>`;
    const details = `<div class="example-record" hidden>
      ${actionable ? "" : `<p>${expired}</p><div class="example-owner">${who}${context}</div>`}
      <div class="line"><span class="fill">${duration}</span><button class="btn mini" data-act="exampleLog">${log}</button>${actionable ? "" : menu}</div>
    </div>`;
    if (!actionable) return `<article class="failure-report example-status rp-talk">
      <button class="rp-foldline" data-act="exampleRecord" aria-expanded="false" ${tip(expired)}>
        <span class="example-symbol">${i(trying ? "retry" : "error", "row")}</span>
        <span class="rp-foldlabel">Dawei</span><span class="rp-foldsub">${expired}</span>
        <span class="${trying ? "" : "failure-state"}">${state}</span><time>09:45</time>
      </button>${details}
    </article>`;
    return `<article class="failure-report example-retry">
      <div class="example-body">
        <button class="example-cause" data-act="exampleRecord" aria-expanded="false" ${tip(expired)}>
          ${i("error", "row")}
          <span class="example-explanation"><b class="clip">${expired}${text(".", "。")}</b><span>${instruction}</span></span>
          <time>09:45</time>
        </button>
        <div class="example-owner">${who}${context}</div>
      </div>
      <div class="line example-actions"><button class="btn mini" data-act="exampleRetry">${i("retry", "inline")}${retry}</button>${menu}</div>
      ${details}
    </article>`;
  }

  const card = (request, answers) => Q.decision(answers.has(request) ? "answered" : "open", request, answers.get(request));

  function history(n, answers, inbox) {
    const status = text(
      "Address, delivery and payment now fit on one page. Mei is checking the decline message and Jun is testing the route back to the address on a phone.",
      "地址、配送和付款都放在同一页了。Mei 正在检查拒付提示，Jun 在手机上测试如何返回修改地址。",
    );
    const lead = text("Lead", "负责人");
    if (n === 0) return sender("lead", "Lin", lead, "09:34",
      `<div class="text" data-message="checkout">${text("Let’s test a one-page checkout on phones.", "我们来测试手机端的单页结账流程。")}</div>`) +
      (inbox ? sender("lead", "Lin", lead, "09:37", card(stockCheck, answers)) : "");
    if (n === 2) return failure(false);
    if (n !== 1) return sender("lead", "Lin", lead, "09:41", `<div class="text">${threads[n].preview}</div>`);
    return sender("lead", "Lin", lead, "09:41", `<div class="text">${status}</div>`) +
      failure(true) +
      sender("mira", "Mei", text("Frontend", "前端"), "09:47",
        `<div class="text">${text("The error stays under the total, where the customer can still see the amount.", "错误提示放在合计下方，顾客仍能看到金额。")}</div>`) +
      sender("kai", "Xiaoyu", text("Payments", "支付"), "09:54", card(refund, answers));
  }

  function conversation(n, answers, inbox) {
    const write = text("Write to this thread", "发消息到这个 thread");
    return `<div class="conversation">
      <div class="history"><div class="stream">${history(n, answers, inbox)}</div></div>
      <div class="dock"><div class="composer">
        <textarea rows="1" aria-label="${write}" placeholder="${write}"></textarea>
        <div class="composer-tools">
          <button class="tool" aria-label="${text("Attach", "添加附件")}">${i("attach", "control")}</button>
          <button class="tool" aria-label="${text("Mention", "提及成员")}">${i("at", "control")}</button>
          <span class="composer-gap"></span><span class="composer-target clip"></span>
          <button class="tool send" data-act="send" aria-label="${text("Send", "发送")}" disabled>${i("send", "control")}</button>
        </div>
      </div></div>
    </div>`;
  }

  Q.dialogs.inbox = (app) => {
    const title = text("Decisions", "待我决定");
    const source = (thread, request, from, time) => {
      const destination = project + " / " + threads[thread].title;
      const label = text(`Open in chat · ${destination}`, `在聊天中打开 · ${destination}`);
      return `<div class="inbox-item">
        <div class="inbox-group-head inbox-source">
          <button class="inbox-group-link" data-thread="${thread}" aria-label="${label}" ${tip(label)}>
            ${Q.groupIcon(1)}<span class="clip">${project}</span>
            <span class="inbox-separator" aria-hidden="true">/</span>
            <span class="clip inbox-thread">${threads[thread].title}</span>${i("arrow-right", "inline")}
          </button>
          <small class="inbox-meta">${from} · <time>${time}</time></small>
        </div>
        ${card(request, app.inbox.answers)}
      </div>`;
    };
    const items = source(1, refund, text("Xiaoyu · Payments", "Xiaoyu · 支付"), "09:54") +
      source(0, stockCheck, text("Lin · Lead", "Lin · 负责人"), "09:37");
    const close = Q.tool("close", text("Close", "关闭"), "dismiss");
    return [title, `<div class="stack"><div class="inbox-dialog">${items}</div></div>`,
      "", `<div class="spread modal-title"><h2>${title}</h2>${close}</div>`];
  };

  function mountConversation(container, key) {
    container.innerHTML = `<div class="desktop" lang="${en ? "en" : "zh-CN"}" data-page="${key}">
      <div class="canvas thread-example"></div></div>`;
    const app = $(".desktop", container);
    const canvas = $(".canvas", app);
    const inbox = key === "threadDecisions";
    const drafts = new Map();
    const replies = new Map();
    const answers = new Map();
    app.inbox = { answers };
    let current;
    const answerText = () => answers.get(refund) || "";
    app.refreshDecisions = () => {
      for (const list of all(".thread-example-list", app)) list.outerHTML = threadList(current, answerText());
    };
    function show(n) {
      if (current != null) drafts.set(current, $(".composer textarea", app).value);
      current = n;
      canvas.innerHTML = threadList(n, answerText()) + heading(n, answerText(), key !== "threadMain") + conversation(n, answers, inbox);
      const decision = $(".decision.open", canvas);
      const draft = decision && replies.get(decision.dataset.request);
      if (draft?.choice) $(`[data-choice="${draft.choice}"]`, decision).click();
      else if (draft?.text) {
        const reply = $(".decision-reply", decision);
        reply.value = draft.text;
        reply.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const area = $(".composer textarea", app);
      area.value = drafts.get(n) || "";
      if (area.value) area.dispatchEvent(new Event("input", { bubbles: true }));
      const list = $(".thread-pop", app);
      const trigger = $(".conversation-title > button", app);
      list.addEventListener("beforetoggle", ({ newState }) => {
        trigger.setAttribute("aria-expanded", newState === "open");
        if (newState !== "open") return;
        const { bottom, left } = trigger.getBoundingClientRect();
        list.style.top = `${bottom + 4}px`;
        list.style.left = `${Math.max(8, Math.min(left, innerWidth - 328))}px`;
        list.style.maxHeight = `${innerHeight - bottom - 12}px`;
      });
      list.addEventListener("toggle", ({ newState }) => {
        if (newState === "open") list.focus();
      });
      const scroller = $(".history", app);
      scroller.scrollTop = scroller.scrollHeight;
    }
    app.addEventListener("contextmenu", (event) => {
      const target = event.target.closest(".failure-report, .conversation-title");
      const button = target && $('[data-act="actions"]', target.closest(".failure-report, .heading-in"));
      if (!button) return;
      event.preventDefault();
      button.click();
    });
    app.addEventListener("input", ({ target }) => {
      if (target.matches(".decision-reply")) replies.set(target.closest(".decision").dataset.request, { text: target.value });
    });
    app.addEventListener("click", (event) => {
      const report = event.target.closest(".failure-report");
      if (report && event.target.closest('[data-act="exampleRetry"]')) {
        event.stopPropagation();
        const parent = report.parentElement;
        report.outerHTML = failure(true, true);
        $(".example-status .rp-foldline", parent).focus({ preventScroll: true });
        return;
      }
      const record = event.target.closest('[data-act="exampleRecord"]');
      if (record) {
        event.stopPropagation();
        const detail = $(".example-record", report);
        detail.hidden = !detail.hidden;
        record.setAttribute("aria-expanded", String(!detail.hidden));
        return;
      }
      if (event.target.closest('[data-act="exampleOrigin"]')) {
        event.stopPropagation();
        const { thread, message } = threads[current].origin;
        show(thread);
        const row = message !== null && $(`[data-message="${message}"]`, canvas)?.closest(".message");
        if (row) return Q.focusMessage(row);
        const title = $(".conversation-title", canvas);
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
        return;
      }
      const choice = event.target.closest("[data-choice]");
      if (choice) replies.set(choice.closest(".decision").dataset.request, { choice: choice.dataset.choice });
      const button = event.target.closest("[data-thread]");
      if (!button) return;
      const inMenu = !!button.closest(".thread-pop");
      const jump = !!button.closest(".inbox-source");
      if (jump) Q.dismiss(app);
      show(Number(button.dataset.thread));
      if (jump) {
        const request = $(".decision.open, .decision.answered summary", canvas);
        request.focus({ preventScroll: true });
        request.scrollIntoView({ block: "center" });
        return;
      }
      $(inMenu ? ".conversation-title > button" : '[aria-current="page"]', app).focus({ preventScroll: true });
    });
    app.addEventListener("keydown", (event) => {
      const list = event.target.closest(".thread-example-list, .thread-pop");
      if (!list) return;
      const rows = all("[data-thread]", list);
      const from = rows.indexOf(event.target);
      const next = { ArrowDown: from + 1, ArrowUp: from < 0 ? rows.length - 1 : from - 1, Home: 0, End: rows.length - 1 }[event.key];
      if (next == null) return;
      event.preventDefault();
      rows[Math.max(0, Math.min(next, rows.length - 1))].focus();
    });
    show(inbox ? 4 : key === "threadMain" ? 0 : 1);
    if (inbox) Q.modal(app, "inbox");
    return app;
  }

  Q.conversationPages = {
    threadChat: "对话 · thread 列表与标题",
    threadMain: "对话 · 主线",
    threadDecisions: "对话 · 待我决定",
  };
  Q.mountConversation = mountConversation;
})();
