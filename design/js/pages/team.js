(() => {
  const { i, tool, btn, team, av, engine, esc } = Q;
  // The four counters are disjoint, including the cached input.
  const runs = {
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
  const usage = (run) => `<div class="usage stack">
    ${
      run.tokens
        ? `<div class="spread"><b>本轮用量</b><span>${fmt(sum(run.tokens))} tokens</span></div>
      <div class="parts">${run.tokens.map((n, j) => (!n ? "" : `<span>${["新输入", "缓存读", "缓存写", "输出"][j]}<b>${fmt(n)}</b></span>`)).join("")}</div>`
        : ""
    }
    ${run.context ? `<div class="line">上下文 <span class="fill">${run.context[1] ? `<span class="context-bar" style="--percent:${context(run.context)}"></span>` : ""}</span>${fmt(run.context[0])}${run.context[1] ? ` / ${fmt(run.context[1])}` : ""}</div>` : ""}
    ${run.files.length ? `<div class="line"><span>改动 ${run.files.length} 个文件</span><span class="clip fill" title="${run.files.join(" · ")}">${run.files.join(" · ")}</span></div>` : ""}
    <b>最近步骤</b>
    ${run.recent.map((a, j) => `<div class="line"><span class="seq">${run.steps - run.recent.length + j + 1}</span>${activity(a)}</div>`).join("")}
  </div>`;
  const waits = {
    process: { icon: "process", label: "等待：cargo build", when: "12分钟前" },
    card: { icon: "clock", label: "等 #104：群资料库支持浏览、编辑和恢复版本", when: "5分钟前" },
    wakeup: { icon: "wake", label: "等待：检查头像导出结果", when: "8分钟后" },
    review: { icon: "stage-review", label: "等负责人审核 #105", when: "3分钟前" },
    boss: { icon: "beacon", label: "待你决定 #111", when: "7分钟前" },
  };
  const waitingFor = ({ icon, label, when }) =>
    `<span class="line waiting-for fill">${i(icon, 14)}<span class="clip">${esc(label)}</span></span><time class="meta">${esc(when)}</time>`;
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
    return `<article class="member ${live || busy ? "working" : wait ? "waiting" : ""} ${open ? "open" : ""}" data-name="${name}" data-status="${status}">
      <button class="member-summary" data-act="${live ? "expand" : "profile"}" ${live ? `aria-expanded="${open}"` : ""} title="${esc(title)}">
        <span class="portrait">${av(name, 32)}</span>
        <span class="fill stack">
          <span class="line"><b class="clip">${name}</b>
          ${live ? metrics(run) : wait ? waitingFor(wait) : `<span class="clip dim fill">${role}</span><span class="meta line">${special[status]}</span>`}</span>
          ${live ? `<span class="line">${activity(run.recent.at(-1))}<span class="fold">${i("chevron-down", 14)}</span></span>` : ""}
        </span>
      </button>
      ${
        live
          ? `<div class="unfold" ${open ? "" : "inert"}><div><div class="member-body stack">
        <div class="spread">${engine(name)}${btn("成员详情", "profile", "arrow-right", "mini")}</div>
        ${usage(run)}
        <div class="spread">${btn("停止本轮", "stop", "stop", "mini")}${btn("查看日志", "log", "terminal", "mini")}</div>
      </div></div></div>`
          : ""
      }
      ${status === "error" ? btn("重试", "retry", "retry", "mini") : ""}
    </article>`;
  }
  function members(open) {
    const rows = [
      ["lead", "idle"],
      ["mira", "live", { open }],
      ["kai", "live"],
      ["iris", "idle", { waiting: waits.wakeup }],
      ["otto", "idle", { waiting: waits.process }],
    ];
    const working = rows.filter(([, status]) => status === "live" || status === "busy").length;
    const waiting = rows.filter(([, status, data]) => status === "idle" && data?.waiting).length;
    const summary = [working && `${working} 人工作中`, waiting && `${waiting} 人等待中`].filter(Boolean).join(" · ");
    return `<div class="team-list">
      <div class="line section-title"><div class="line section-caption"><h3>成员</h3><small class="fill">${summary}</small><small>${rows.length} 人</small></div>${tool("plus", "添加成员", "recruit", "mini")}</div>
      ${rows.map((row) => member(...row)).join("")}
    </div>`;
  }
  Object.assign(Q, { runs, waits, amount, duration, metrics, usage, activity, member, members });
})();
