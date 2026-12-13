(() => {
  const { i, tool, btn, team, av, engine, esc } = Q;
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
    return `<span class="line action" title="${esc(label + " " + target)}">${i(icon, 14)}<span class="verb">${label}</span>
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
    return `<span class="line action fill" ${Q.tip((label + " " + target).trim())}>${i(icon, 14)}<span class="clip">${esc(verb)}${target ? " " + subject(icon, target, false) : ""}</span></span>`;
  }
  const elapsed = (seconds) => seconds < 60 ? "刚刚" : seconds < 3600
    ? `${Math.floor(seconds / 60)} 分钟` : `${Math.floor(seconds / 3600)} 小时`;
  const context = ([used, size]) => (size ? `${Math.round((used / size) * 100)}%` : amount(used));
  const metrics = (run) => `<span class="metrics">
    <span><b data-steps>${run.steps}</b> 步</span>
    ${
      run.tokens
        ? `<span title="本轮共 ${fmt(sum(run.tokens))} tokens"><b>${amount(sum(run.tokens))}</b> tokens</span>`
        : run.context
          ? `<span>上下文 <b>${context(run.context)}</b></span>`
          : ""
    }
    <time data-seconds="${run.seconds}">${duration(run.seconds)}</time></span>`;
  const counters = (run, name) => `
    ${name && !run.tokens ? engine(name) : ""}
    ${
      run.tokens
        ? `<div class="spread">${name ? engine(name) : "<b>本轮用量</b>"}<span>${fmt(sum(run.tokens))} tokens</span></div>
      <div class="parts">${run.tokens.map((n, j) => (!n ? "" : `<span>${["新输入", "缓存读", "缓存写", "输出"][j]}<b>${fmt(n)}</b></span>`)).join("")}</div>`
        : ""
    }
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
  function progress(name, run, details = false) {
    // The specimen's last step is already the headline. Show its predecessors newest first.
    const prior = run.recent.slice(0, -1).reverse().slice(0, 3);
    const hasUsage = run.tokens || run.context;
    const files = run.files.join(" · ");
    return `<div class="line progress-now">${currentActivity(run.recent.at(-1), true)}${runCounts(run)}</div>
      <div class="progress stack">
        ${files ? `<span class="changed" tabindex="0" ${Q.tip(files)}>已改动 ${run.files.length} 个文件</span>` : ""}
        ${prior.length ? `<div class="stack recent" role="list" aria-label="之前的步骤">
          ${prior.map(([icon, label, target]) =>
            `<div class="line" role="listitem" title="${esc(label + " " + target)}">${esc(label)}<span class="clip fill">${subject(icon, target, false)}</span></div>`).join("")}</div>` : ""}
        ${hasUsage ? "" : engine(name)}
        <div class="line member-tools">
          ${hasUsage ? `<button class="line run-stats" data-act="usage" aria-expanded="${details}">
            ${i("chevron-right", 14)}模型与用量</button>` : ""}
          <span class="fill"></span>
          ${Q.actions("成员操作", [["成员详情", "profile", "person", "D"], ["运行日志", "log", "terminal", "L"]], true)}
          ${btn("停止本轮", "stop", "stop", "mini ghost")}
        </div>
        ${hasUsage ? `<div class="stack usage" ${details ? "" : "hidden"}>${counters(run, name)}</div>` : ""}
      </div>`;
  }
  const waits = {
    process: { icon: "process", label: "等 cargo build", when: "12分钟前" },
    card: { icon: "clock", label: "等 #104：群资料库支持浏览、编辑和恢复版本", when: "5分钟前" },
    wakeup: { icon: "wake", label: "等头像导出", when: "8分钟后" },
    review: { icon: "stage-review", label: "等负责人审核 #105", when: "3分钟前" },
    boss: { icon: "beacon", label: "待你决定 #111", when: "7分钟前" },
  };
  const workDuration = (text) => text === "刚刚" ? "刚开始工作" : `已工作 ${text}`;
  const liveHint = (name, run) => [name, team[name][1], team[name][3],
    workDuration(elapsed(run.seconds)), run.recent.at(-1).slice(1).join(" ").trim(), countHint(run)].join(" · ");
  function member(name, status = "idle", { open = false, run = runs[name], waiting } = {}) {
    const role = team[name][1],
      live = status === "live",
      busy = status === "busy",
      wait = status === "idle" && waiting,
      expandable = live || wait;
    const durationText = wait && wait.when.replace(/前$/, "").replace(/(\d)(分钟|小时|天)/, "$1 $2");
    const scheduled = wait && durationText.endsWith("后");
    const waitHint = wait && (scheduled ? `${durationText}唤醒` : `已等 ${durationText}`);
    const title = live ? liveHint(name, run) : [name, role, team[name][3], wait?.label, waitHint].filter(Boolean).join(" · ");
    const state = wait ? "waiting" : live || busy ? "working" : "";
    const time = live ? `<time class="elapsed" data-seconds="${run.seconds}">${elapsed(run.seconds)}</time>`
      : wait ? `<time${scheduled ? " data-until" : ""}>${esc(durationText)}</time>` : "准备中";
    const detail = live ? progress(name, run) : wait ? `<div class="progress stack">
      <div class="line waiting-for">${i(wait.icon, 14)}<span>${esc(wait.label)}</span></div></div>
      <div class="line member-tools">${btn("成员详情", "profile", "person", "mini ghost")}</div>` : "";
    const value = state ? `<span class="member-state${wait?.icon === "beacon" ? " attention" : ""}">
        ${live ? runCounts(run, true) : ""}${Q.statusMark(state)}${time}</span>`
      : status === "error" ? `<span class="line alert">${i("warning", 14)}上一轮出错</span>`
      : status === "stopped" ? "已停止" : "";
    return `<article class="member ${state} ${open ? "open" : ""}" data-name="${name}" data-status="${status}">
      <button class="member-summary" data-act="${expandable ? "expand" : "profile"}" ${expandable ? `aria-expanded="${open}"` : ""} ${Q.tip(title)}>
        <span class="portrait">${av(name, 28)}</span><b class="clip">${name}</b>
        ${name === "lead" ? "<small>负责人</small>" : ""}${state ? "" : '<span class="fill"></span>'}${value}
      </button>
      ${expandable ? `<div class="unfold" ${open ? "" : "inert"}><div><div class="member-body stack">
        ${detail}
      </div></div></div>` : ""}
      ${status === "error" ? btn("重试", "retry", "retry", "mini") : ""}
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
    const working = rows.filter(([, status]) => status === "live" || status === "busy").length;
    const waiting = rows.filter(([, status, data]) => status === "idle" && data?.waiting).length;
    return `<div class="line section-title"><div class="line section-caption"><h3 title="共 ${rows.length} 人">成员</h3>${Q.statusSummary(working, waiting)}</div>${tool("plus", "添加成员", "recruit", "mini")}</div>
      <div class="team-list" style="--team-count:${rows.length}">${rows.map((row) => member(...row)).join("")}</div>`;
  }
  Object.assign(Q, { runs, waits, amount, tokenSum: sum, countHint, duration, elapsed, metrics, usage, workDuration, liveHint, progress, activity, currentActivity, member, members, roster });
})();
