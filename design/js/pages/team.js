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
  function currentActivity([icon, label, target]) {
    return `<span class="line action fill" title="${esc(label + " " + target)}">${i(icon, 14)}<span class="clip"><span class="when-open">正在</span>${esc(label)} ${subject(icon, target, true)}</span></span>`;
  }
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
  const counters = (run) => `
    ${
      run.tokens
        ? `<div class="spread"><b>本轮用量</b><span>${fmt(sum(run.tokens))} tokens</span></div>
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
  function progress(name, run, details = false) {
    // The specimen's last step is already the headline. Show its predecessors newest first.
    const prior = run.recent.slice(0, -1).reverse().slice(0, 3);
    const amountLabel = run.tokens ? amount(sum(run.tokens)) + " tokens"
      : run.context ? "上下文 " + context(run.context) : "";
    const files = esc(run.files.join(" · "));
    return `<div class="progress stack">
      ${files ? `<section class="stack changed"><h4>改动文件 <small>${run.files.length}</small></h4>
        <span class="clip" title="${files}">${files}</span></section>` : ""}
      ${prior.length ? `<section class="stack recent"><h4>最近步骤</h4>${prior.map(([icon, label, target], j) =>
        `<div class="line" title="${esc(label + " " + target)}"><span class="seq">${run.steps - j - 1}</span>${i(icon, 14)}${esc(label)}<span class="clip fill">${subject(icon, target, false)}</span></div>`).join("")}</section>` : ""}
      ${amountLabel ? `<button class="line run-stats" data-act="usage" aria-expanded="${details}">
        ${engine(name)}<span class="fill"></span>${amountLabel}${i("chevron-right", 14)}</button>
        <div class="stack usage" ${details ? "" : "hidden"}>${counters(run)}</div>` : engine(name)}
    </div>`;
  }
  const waits = {
    process: { icon: "process", label: "等待：cargo build", when: "12分钟前" },
    card: { icon: "clock", label: "等 #104：群资料库支持浏览、编辑和恢复版本", when: "5分钟前" },
    wakeup: { icon: "wake", label: "等待：检查头像导出结果", when: "8分钟后" },
    review: { icon: "stage-review", label: "等负责人审核 #105", when: "3分钟前" },
    boss: { icon: "beacon", label: "待你决定 #111", when: "7分钟前" },
  };
  const waitingFor = ({ icon, label }) =>
    `<span class="line waiting-for">${i(icon, 14)}<span class="clip">${esc(label)}</span></span>`;
  function member(name, status = "idle", { open = false, run = runs[name], waiting } = {}) {
    const role = team[name][1],
      live = status === "live",
      busy = status === "busy",
      wait = status === "idle" && waiting;
    const special = {
      error: `<span class="line alert">${i("warning", 14)}上一轮出错</span>`,
      stopped: "已停止",
      busy: "正在准备",
      idle: "",
    };
    const title = [name, role, team[name][3], wait?.label].filter(Boolean).join(" · ");
    const time = live ? `<time data-seconds="${run.seconds}">${duration(run.seconds)}</time>`
      : wait ? `<time>${esc(wait.when)}</time>` : "";
    const identity = name === "lead" ? `<small>负责人</small>` : !live && !wait && status === "idle"
      ? `<small class="idle-role clip fill">${esc(role)}</small>` : "";
    const steps = live ? `<small class="when-open"><span data-steps>${run.steps}</span> 步</small>` : "";
    return `<article class="member ${live || busy ? "working" : wait ? "waiting" : ""} ${open ? "open" : ""}" data-name="${name}" data-status="${status}">
      <button class="member-summary" data-act="${live ? "expand" : "profile"}" ${live ? `aria-expanded="${open}"` : ""} title="${esc(title)}" aria-description="${esc(role)}">
        <span class="portrait">${av(name, 28)}</span>
        <span class="fill stack">
          <span class="line"><b class="clip">${name}</b>
          ${identity}${steps}${time || (special[status] ? `<span class="meta line">${special[status]}</span>` : "")}</span>
          ${live ? `<span class="line">${currentActivity(run.recent.at(-1))}<span class="fold">${i("chevron-down", 14)}</span></span>` : wait ? waitingFor(wait) : ""}
        </span>
      </button>
      ${
        live
          ? `<div class="unfold" ${open ? "" : "inert"}><div><div class="member-body stack">
        ${progress(name, run)}
        <div class="line member-tools">${btn("成员详情", "profile", "", "mini ghost")}${btn("查看日志", "log", "terminal", "mini ghost")}<span class="fill"></span>${btn("停止本轮", "stop", "stop", "mini")}</div>
      </div></div></div>`
          : ""
      }
      ${status === "error" ? btn("重试", "retry", "retry", "mini") : ""}
    </article>`;
  }
  function roster(page) {
    const rows = [
      ["lead", "idle"],
      ["mira", "live", { open: page === "expanded" }],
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
    const summary = [working && `${working} 人工作中`, waiting && `${waiting} 人等待中`].filter(Boolean).join(" · ");
    return `<div class="line section-title"><div class="line section-caption"><h3>成员</h3><small class="team-total">${rows.length} 人</small><small class="fill">${summary}</small></div>${tool("plus", "添加成员", "recruit", "mini")}</div>
      <div class="team-list">${rows.map((row) => member(...row)).join("")}</div>`;
  }
  Object.assign(Q, { runs, waits, amount, duration, metrics, usage, progress, activity, currentActivity, member, members, roster });
})();
