(() => {
  const { av, i, tool, btn, team, esc, metrics, activity } = Q;
  const ref = (id = 104, title = "群资料库") =>
    btn(`#${id} ${title}`, "task", "stage-active", "ref", `data-id="${id}"`);
  const quote = (text) => `<div class="quote line">${i("reply", 14)}<span class="clip">${text}</span></div>`;
  function message(name, body, time = "14:26", extra = "") {
    const own = name === "boss";
    const actions = `<div class="actions line">${tool("reply", "回复", "reply", "mini")}${tool("copy", "复制正文", "copy", "mini")}${extra.includes("sheet") ? tool("library", "把附件存入群资料", "save", "mini") : ""}</div>`;
    return `<article class="message ${own ? "own" : ""}" data-name="${name}">
      ${own ? "" : av(name, 36)}<div class="message-in">
      ${own ? "" : `<div class="by line"><b>${name}</b><small>${team[name][1]}</small><time>${time}</time>${actions}</div>`}
      <div class="text">${body}</div>${extra}
      ${own ? `<div class="receipt line">${actions}<time>${time}</time>${av("lead", 16)}<span class="seen">已读</span></div>` : ""}</div>
    </article>`;
  }
  const sheet = () => `<button class="sheet" data-act="art" aria-label="预览附件 四季布偶.svg">
    <span class="cast">${["director", "hare", "hedgehog", "fox", "seal"].map((n) => av(n, 61)).join("")}</span>
    <span class="line meta">${i("image", 16)}<span class="filename">四季布偶.svg</span><span class="fill"></span>82 KB</span>
  </button>`;
  const steps = (run = Q.runs.mira, live = true) => `<details class="steps">
    <summary class="line">${live ? `<span class="rhythm line meta">${i("steps", 16)}进行中</span>` : i("steps", 16)}
      ${metrics(run)}<span class="meta">${run.files.length} 个文件</span>${i("chevron-right", 14)}
    </summary>
    <div class="stack">${run.recent.map(activity).join("")}</div></details>`;
  const question = "同名附件存入资料库时，怎么处理？";
  const choices = ["保留两份，自动编号", "覆盖并保留旧版本"];
  function decision(state = "open") {
    return `<div class="decision stack ${state}" data-state="${state}">
    ${
      state === "answered"
        ? `<span class="line">${i("check", 16)}已答复 · ${choices[0]}</span>`
        : `<div class="line"><span class="attention line">${i("beacon", 16)}待你决定</span></div>
      <h3>${question}</h3><p>建议保留两份，避免把不同成员的同名文件当成同一份。资料浏览和编辑可以先上线。</p>
      <div class="choices stack">${choices.map((c, j) => btn(`<span class="choice-letter">${j ? "B" : "A"}</span>${c}${j ? "" : "<small>建议</small>"}`, "choose", "", "", `data-choice="${j}"`)).join("")}
      <div class="spread">${btn("其他回复", "reply", "reply", "ghost")}${btn("确认答复", "answer", "send", "primary", "disabled")}</div></div>`
    }
    </div>`;
  }
  const pin = () =>
    `<button hidden class="pin line" data-act="question" aria-label="待你决定 · 同名附件怎么处理？" title="待你决定 · 同名附件怎么处理？">${i("beacon", 16)}<span class="clip">待你决定<span class="pin-subject"> · 同名附件怎么处理？</span></span>${i("arrow-right", 14)}</button>`;
  const system = (text, icon = "library") => `<div class="notice center">${i(icon, 14)}${text}</div>`;
  const conversations = {
    海报与插画: ["海报的窄版也导出一份。", "窄版的标题已经改成两行，头像留白也调整好了。"],
    桌面自动化: ["把这两天的运行记录整理一下。", "昨天有两次重试，今天的四轮都跑完了。"],
    设计资料: ["把尺寸说明和导出图放在一起。", "尺寸说明已经和示例图存进设计文件夹。"],
    周末读书会: ["这周读到哪一章？", "这周读第三章，周六下午讨论。"],
    轻舟工作室: ["MacBook 上能打开那张图吗？", "可以，刚刚打开了这份附件。"],
  };
  function chat(page, group) {
    if (conversations[group]) {
      const [request, response] = conversations[group];
      return `<div class="history"><div class="stream">${system("今天 · 14:20", "clock")}${message("boss", request, "14:20")}${message("lead", response, "14:21", group === "轻舟工作室" ? sheet() : "")}</div></div>`;
    }
    const ask = page === "decision",
      answered = page === "answered";
    return `<div class="history"><div class="stream">
      ${system("今天 · 14:10", "clock")}
      <details class="wake-note"><summary>${i("wake", 14)}kai 按约定醒来，继续 #card-103 · 14:11${i("chevron-right", 13)}</summary><p>复查两台电脑上的资料版本。</p></details>
      ${message("lead", `群资料库已经能浏览和编辑。${ref()} 还差附件存入和版本恢复，我让 <b>@mira</b> 和 <b>@kai</b> 分别验证。`, "14:12")}
      ${message("boss", "拿一份真实的附件走一遍，看看换台电脑能不能打开。", "14:14")}
      ${message("iris", "新版头像和导出尺寸都在这里。", "14:17", `<div class="attachment">${sheet()}${tool("library", "存入群资料", "save", "save-file mini")}</div>`)}
      ${page === "story" ? "" : system("mira 将「四季布偶.svg」存入群资料")}
      ${
        page === "story"
          ? ""
          : message(
              "mira",
              `在 MacBook 上打开了 ${btn("四季布偶.svg", "libraryDoc", "library", "ref")}，校验值一致。原消息里的附件也还在。`,
              "14:21",
              steps(
                {
                  ...Q.runs.mira,
                  steps: 12,
                  tokens: [6280, 63100, 6320, 860],
                  seconds: 225,
                  files: ["api.ts", "library.css"],
                  recent: [
                    ["search", "查看", "api.ts"],
                    ["edit", "编辑", "library.css"],
                    ["terminal", "运行", "pnpm test library"],
                  ],
                },
                false,
              ),
            )
      }
      ${page === "story" ? "" : message("boss", `<b>@kai</b> 再试一下恢复旧版本，确认两台电脑都能看到。`, "14:23")}
      ${page === "story" ? "" : message("kai", `恢复后会新增一个版本，原记录都在。我正用 ${btn("四季布偶.svg", "libraryDoc", "library", "ref")} 验证 ${ref(103, "恢复指定版本")} 的同步结果。`, "14:25", steps(Q.runs.kai))}
      ${ask || answered ? message("lead", decision(answered ? "answered" : "open"), "14:28") : ""}
    </div></div>`;
  }
  const picker = () =>
    `<div class="picker stack">${Object.keys(team)
      .map(
        (n, j) =>
          `<button class="line ${j ? "" : "hover"}" data-act="mention" data-name="${n}">${av(n, 24)}<b>${n}</b><small>${team[n][1]}</small></button>`,
      )
      .join("")}</div>`;
  const fileChip = () =>
    `<span class="line file-chip">${i("image", 16)}四季布偶.svg ${tool("close", "移除附件", "remove", "mini")}</span>`;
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
      <textarea rows="1" aria-label="消息" placeholder="${off ? "正在重新连接…" : "发消息，按 @ 提及成员"}" ${off || pending ? "disabled" : ""}>${esc(draft)}</textarea>
      <div class="line tools">${tool("attach", "添加附件", "attach", "", off || pending ? "disabled" : "")}${tool("at", "提及成员", "at", "", off || pending ? "disabled" : "")}
      <span class="fill"></span><span class="target line meta clip">${pending ? "发送中" : state === "error" ? "发送失败" : state === "mention" ? "" : draft ? "发给 " + (draft.match(/@(\w+)/)?.[1] || "lead") : ""}</span>
      ${tool(state === "error" ? "retry" : "send", state === "error" ? "重试" : "发送", "send", draft || attached ? "primary" : "", off || pending || (!draft && !attached) ? "disabled" : "")}</div>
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
    question,
    choices,
    system,
    chat,
    picker,
    fileChip,
    composer,
  });
})();
