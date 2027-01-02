(() => {
  const { i, tool, btn, team, av, esc } = Q;
  // The four counters are disjoint, including the cached input.
  const runs = {
    stella: {
      seconds: 135,
      steps: 5,
      tokens: [9610, 1137210, 0, 3180],
      context: [41120, 128000],
      files: ["team.js", "tasks.css"],
      recent: [
        ["search", "查看", "tasks.css"],
        ["edit", "编辑", "team.js"],
        ["terminal", "运行", "pnpm lint"],
        ["terminal", "运行", "python check.py"],
      ],
    },
    mira: {
      seconds: 524,
      steps: 26,
      tokens: [14320, 158610, 8670, 4620],
      context: [61340, null],
      files: ["LibraryTab.tsx", "library.css", "zh-CN.json"],
      recent: [
        ["search", "查看", "attachments.ts"],
        ["terminal", "运行", "pnpm test library"],
        ["edit", "编辑", "LibraryTab.tsx"],
      ],
    },
    kai: {
      seconds: 165,
      steps: 9,
      tokens: [824, 69572, 0, 2134],
      context: [32854, 258400],
      files: ["store.rs"],
      recent: [
        ["search", "查看", "model.rs"],
        ["edit", "编辑", "store.rs"],
        ["terminal", "运行", "cargo test library::restore"],
      ],
    },
    iris: {
      seconds: 3721,
      steps: 112,
      context: [93000, 150000],
      files: ["portraits.svg"],
      recent: [
        ["search", "查看", "troupe.js"],
        ["edit", "编辑", "portraits.svg"],
      ],
    },
  };
  const justStarted = {
    seconds: 16,
    steps: 2,
    tokens: [1250, 39921, 0, 218],
    files: [],
    recent: [
      ["terminal", "运行", 'ipconfig | findstr /R /C:"IPv4"'],
      ["terminal", "运行", "Get-Content"],
    ],
  };
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const amount = (n) =>
    n < 1000 ? n.toString() : n < 999950 ? +(n / 1e3).toFixed(1) + "k" : +(n / 1e6).toFixed(2) + "M";
  const fmt = (n) => n.toLocaleString("en-US");
  const duration = (n) => {
    const h = Math.floor(n / 3600),
      m = Math.floor(n / 60) % 60,
      s = n % 60;
    return h ? `${h}时 ${m}分` : m ? `${m}分 ${String(s).padStart(2, "0")}秒` : `${s}秒`;
  };
  function activity([icon, label, target]) {
    // Keep the executable and last argument intact before clipping a long path.
    const words = target.split(/\s+/);
    const tail = words.pop();
    const first = words.shift();
    return `<span class="line action" title="${esc(label + " " + target)}">${i(icon, "inline")}<span class="verb">${label}</span>
      <span class="command">${first ? `<span>${esc(first)} </span>` : ""}${words.length ? `<span class="clip">${esc(words.join(" "))} </span>` : ""}<span class="clip">${esc(tail)}</span></span></span>`;
  }
  // Keep the program and the distinguishing end of a step, not the shell's install path.
  function subject(icon, target, compact) {
    if (icon !== "terminal") return esc(icon === "edit" ? target.split(/[\\/]/).at(-1) : target);
    const text = target.trim();
    const executable = text.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
    const program = (executable?.slice(1).find(Boolean) || "").split(/[\\/]/).at(-1).replace(/\.exe$/i, "");
    if (!program) return "命令";
    if (compact) return esc(program);
    const rest = text.slice(executable[0].length).trim();
    const tail = rest.replace(/["']$/, "").split(/[\s\\/]/).at(-1);
    return rest.length > 24 && tail ? esc(program + " … " + tail) : esc(program + " " + rest);
  }
  function currentActivity([icon, label, target], compact = false) {
    const verb = compact && icon === "lamp" ? "思考中" : compact && icon === "edit" ? "在改" : "正在" + label;
    return `<span class="line action fill" ${Q.tip((label + " " + target).trim())}>${i(icon, "inline")}<span class="clip">${esc(verb)}${target ? " " + subject(icon, target, false) : ""}</span></span>`;
  }
  const elapsed = (seconds) => seconds < 60 ? "刚刚" : seconds < 3600
    ? `${Math.floor(seconds / 60)} 分钟` : `${Math.floor(seconds / 3600)} 小时`;
  const context = ([used, size]) => (size ? `${Math.round((used / size) * 100)}%` : amount(used));
  const metrics = (run, showSteps = true) => `<span class="metrics">
    ${showSteps ? `<span><b data-steps>${run.steps}</b> 步</span>` : ""}
    ${
      run.tokens
        ? `<span title="本轮共 ${fmt(sum(run.tokens))} tokens"><b data-tokens>${amount(sum(run.tokens))}</b> tokens</span>`
        : run.context
          ? `<span>上下文 <b>${context(run.context)}</b></span>`
          : ""
    }
    <time data-seconds="${run.seconds}">${duration(run.seconds)}</time></span>`;
  const counters = (run) => `
    ${run.tokens ? `<div class="spread"><b>本轮用量</b><span>${fmt(sum(run.tokens))} tokens</span></div>
      <div class="parts">${run.tokens.map((n, j) => (!n ? "" : `<span>${["新输入", "缓存读", "缓存写", "输出"][j]}<b>${fmt(n)}</b></span>`)).join("")}</div>` : ""}
    ${run.context ? `<div class="line">上下文 <span class="fill">${run.context[1] ? `<span class="context-bar" style="--percent:${context(run.context)}"></span>` : ""}</span>${fmt(run.context[0])}${run.context[1] ? ` / ${fmt(run.context[1])}` : ""}</div>` : ""}`;
  const filesChanged = (run) => run.files.length
    ? `<div class="line changed"><span>改动 ${run.files.length} 个文件</span><span class="clip fill" title="${esc(run.files.join(" · "))}">${esc(run.files.join(" · "))}</span></div>` : "";
  const usage = (run) => `<div class="usage stack">
    ${counters(run)}${filesChanged(run)}
    <b>最近步骤</b>
    ${run.recent.map((a, j) => `<div class="line"><span class="seq">${run.steps - run.recent.length + j + 1}</span>${activity(a)}</div>`).join("")}
  </div>`;
  // The compact total is for this turn alone. Missing usage is distinct from a reported zero.
  const countHint = (run) => `${run.steps} 步 · ${run.tokens ? fmt(sum(run.tokens)) + " tokens" : "暂未上报用量"}`;
  function runCounts(run, inRow = false) {
    return `<span class="run-counts" ${inRow ? "" : `tabindex="0" ${Q.tip(countHint(run))}`}>
      <span><span data-steps>${run.steps}</span> 步</span>${run.tokens
        ? `<span aria-hidden="true">·</span><span data-tokens aria-label="${fmt(sum(run.tokens))} tokens">${amount(sum(run.tokens))}</span>`
        : ""}</span>`;
  }
  // Never turn an unknown context limit into an empty gauge.
  function memberModel(name, usageContext, live) {
    const [, , engine, model] = team[name];
    const [used, size] = usageContext || [];
    const known = used != null && size > 0;
    const label = live ? "本轮上下文" : "上一轮上下文";
    const details = used == null ? "暂无数据" : fmt(used) + (known ? ` / ${fmt(size)}` : "") + " tokens";
    const value = known ? `${amount(used)} / ${amount(size)}` : `上下文 ${used == null ? "—" : amount(used)}`;
    return `<div class="line member-model" role="group" aria-label="模型与上下文" tabindex="0" ${Q.tip(`${model} · ${label} ${details}`)}>
      ${QEngines.engineMark(engine, { size: 14, mode: "color" })}<span class="clip fill">${esc(model)}</span>
      ${known ? `<span class="context-bar" aria-hidden="true" style="--percent:${context(usageContext)}"></span>` : ""}
      <span class="context-value">${value}</span>
    </div>`;
  }
  function progress(run) {
    const prior = run.recent.slice(0, -1).reverse().slice(0, 3);
    const files = run.files.join(" · ");
    return `<div class="line progress-now">${currentActivity(run.recent.at(-1), true)}${runCounts(run)}</div>
      ${files || prior.length ? `<div class="progress stack">
        ${files ? `<span class="changed" tabindex="0" ${Q.tip(files)}>已改动 ${run.files.length} 个文件</span>` : ""}
        ${prior.length ? `<div class="stack recent" role="list" aria-label="之前的步骤">
          ${prior.map(([icon, label, target]) =>
            `<div class="line" role="listitem" title="${esc(label + " " + target)}">${esc(label)}<span class="clip fill">${subject(icon, target, false)}</span></div>`).join("")}</div>` : ""}
      </div>` : ""}`;
  }
  // Idle examples draw on the most recent turn of the same session, if available.
  const lastTurns = {
    lead: { idle: 18 * 60, context: [61340, null] },
    iris: { idle: 11 * 60, context: runs.iris.context },
    otto: { idle: 44 * 60, context: [32854, 258400] },
    rex: { idle: 2 * 3600, context: [46600, 128000] },
  };
  const waits = {
    process: { icon: "process", label: "等 cargo build", when: "12分钟前" },
    card: { icon: "clock", label: "等 #104：知识库支持浏览、编辑和恢复版本", when: "5分钟前" },
    wakeup: { icon: "wake", label: "等头像导出", when: "8分钟后" },
    review: { icon: "stage-review", label: "等负责人审核 #105", when: "3分钟前" },
    boss: { icon: "beacon", label: "待你决定 #111", when: "7分钟前" },
  };
  const workDuration = (text) => text === "刚刚" ? "刚开始工作" : `已工作 ${text}`;
  const liveHint = (name, run) => [Q.shownName(name), team[name][1],
    workDuration(elapsed(run.seconds)), run.recent.at(-1).slice(1).join(" ").trim(), countHint(run)].join(" · ");
  function member(name, status = "idle", { open = false, run = runs[name], waiting, last = lastTurns[name] } = {}) {
    const role = team[name][1],
      live = status === "live",
      busy = status === "busy",
      working = live || busy,
      wait = status === "idle" && waiting;
    const durationText = wait && wait.when.replace(/前$/, "").replace(/(\d)(分钟|小时|天)/, "$1 $2");
    const scheduled = wait && durationText.endsWith("后");
    const waitHint = wait && (scheduled ? `${durationText}唤醒` : `已等 ${durationText}`);
    const title = live ? liveHint(name, run) : [Q.shownName(name), role, wait?.label, waitHint].filter(Boolean).join(" · ");
    const state = wait ? "waiting" : working ? "working" : "";
    const time = live ? `<time class="elapsed" data-seconds="${run.seconds}">${elapsed(run.seconds)}</time>`
      : wait ? `<time>${esc(durationText)}</time>` : `<span class="member-preparing">准备中</span>`;
    const idle = last?.idle == null ? "空闲" : last.idle < 60 ? "刚刚空闲" : `已空闲 ${elapsed(last.idle)}`;
    const note = busy ? "正在准备本轮" : status === "error" ? "上一轮出错" : status === "stopped" ? "已停止" : idle;
    const detail = live ? progress(run) : `<div class="progress stack">
      ${wait ? `<div class="line waiting-for">${i(wait.icon, "inline")}<span>${esc(wait.label)}</span></div>`
        : `<span class="member-idle">${note}</span>`}</div>`;
    const value = state ? `<span class="member-stamp${wait?.icon === "beacon" ? " attention" : ""}" data-pulse="${QAvatars.pulsePhase(name)}">
        ${working ? Q.statusMark(state) : ""}${time}</span>`
      : status === "error" || status === "stopped" ? `<span class="line member-outcome${status === "error" ? " alert" : ""}">${i(status === "error" ? "warning" : "stop", "inline")}${note}</span>` : "";
    return `<article class="member ${state || status} ${open ? "open" : ""}" data-name="${name}" data-status="${status}">
      <button class="member-summary" data-act="expand" aria-expanded="${open}" ${Q.tip(title)}>
        <span class="portrait" data-keep="portrait">${av(name, 28)}${name === "lead" ? `<span class="crown-mark" title="组长">${i("crown", "inline")}</span>` : ""}</span>
        <span class="member-copy"><span class="member-line"><b class="clip" data-keep="name">${esc(Q.shownName(name))}</b>
          <small class="member-role clip">${esc(role)}</small>
          ${live ? `<span class="member-doing">${currentActivity(run.recent.at(-1), true)}</span>`
            : wait ? `<span class="member-why">${i(wait.icon, "inline")}<span class="clip">${esc(wait.label)}</span></span>` : ""}
          <span class="fill"></span>${value}</span>
          ${live ? `<span class="member-counts">${runCounts(run, true)}${run.tokens ? " tokens" : ""}</span>` : ""}
        </span>
      </button>
      <div class="unfold" ${open ? "" : "inert"}><div><div class="member-body stack">
        ${detail}
        ${memberModel(name, working ? (live && run.context) : last?.context, working)}
        <div class="line member-tools">
          ${btn("成员详情", "profile", "person", "mini ghost member-details")}
          <span class="fill"></span>
          ${working ? btn("停止本轮", "stop", "stop", "mini ghost") : ""}
        </div>
      </div></div></div>
    </article>`;
  }
  const thinking = {
    ...runs.mira,
    seconds: 420,
    steps: 30,
    tokens: [14320, 1172390, 8670, 4620],
    files: [],
    recent: [
      ["terminal", "运行", "bash -lc 'git diff --stat || { echo retry; }'"],
      ["terminal", "运行", "bash -lc 'cat MemberList.tsx | cut -c1-205'"],
      ["terminal", "运行", "bash -lc 'cat MemberList.tsx | cut -c1-165'"],
      ["lamp", "思考", ""],
    ],
  };
  function roster(page) {
    if (page === "idleMember" || page === "waitingMember") return [
      ["lead", "idle"],
      ["mira", "live"],
      ["otto", "idle", { open: page === "idleMember" }],
      ["iris", "idle", { waiting: waits.card, open: page === "waitingMember" }],
      ["kai", "live"],
    ];
    if (page === "liveCounts") return [
      ["lead", "idle"],
      ["mira", "live", { run: thinking }],
      ["kai", "live"],
      ["iris", "live"],
      ["otto", "idle", { waiting: waits.process }],
    ];
    if (page === "started") return [["lead", "live", { open: true, run: justStarted }], ["otto", "idle"]];
    const rows = [
      ["lead", "idle"],
      ["mira", "live", page === "thinking" ? { open: true, run: thinking } : { open: page === "expanded" }],
      ["kai", "live"],
      ["iris", "idle", { waiting: waits.wakeup }],
      ["otto", "idle", { waiting: waits.process }],
    ];
    if (page === "expandedNine") rows.push(
      ["rex", "idle", { waiting: waits.card }],
      ["vic", "idle"],
      ["stella", "live", { open: true }],
      ["tess", "idle"],
    );
    return rows;
  }
  function members(page) {
    const rows = roster(page);
    return `<div class="line section-title"><div class="line section-caption"><h3 title="共 ${rows.length} 人">成员</h3></div>${tool("plus", "添加成员", "recruit", "mini")}</div>
      <div class="team-list" style="--team-count:${rows.length}">${rows.map((row) => member(...row)).join("")}</div>`;
  }
  Object.assign(Q, { runs, waits, amount, tokenSum: sum, countHint, duration, elapsed, metrics, usage, workDuration, liveHint, memberModel, progress, activity, currentActivity, member, members, roster });
})();
