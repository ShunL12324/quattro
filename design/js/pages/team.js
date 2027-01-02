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
  // One row of the members tab (features/members/MemberRow.tsx): whoever works, waits or failed.
  function member(name, status = "idle", { run = runs[name], waiting } = {}) {
    const role = team[name][1],
      live = status === "live",
      busy = status === "busy",
      working = live || busy,
      wait = status === "idle" && waiting;
    const durationText = wait && wait.when.replace(/前$/, "").replace(/(\d)(分钟|小时|天)/, "$1 $2");
    const scheduled = wait && durationText.endsWith("后");
    const waitHint = wait && (scheduled ? `${durationText}唤醒` : `已等 ${durationText}`);
    const title = live ? liveHint(name, run) : [Q.shownName(name), role, wait?.label, waitHint].filter(Boolean).join(" · ");
    const state = wait ? "waiting" : working ? "working" : status;
    const copy = live ? `<span class="member-doing">${currentActivity(run.recent.at(-1), true)}</span>`
      : busy ? `<span class="member-doing"><span class="clip">正在准备本轮</span></span>`
      : wait ? `<span class="member-why"><span class="clip">${esc(wait.label)}</span></span>`
      : status === "error" ? `<span class="member-why alert"><span class="clip">上一轮出错</span></span>`
      : status === "stopped" ? `<span class="member-why member-outcome"><span class="clip">已停止</span></span>` : "";
    const stamp = live ? `<span class="member-stamp" data-pulse="${QAvatars.pulsePhase(name)}">${Q.statusMark("working")}<time class="elapsed" data-seconds="${run.seconds}">${elapsed(run.seconds)}</time></span>`
      : wait && !scheduled && wait.icon !== "beacon" ? `<span class="member-stamp"><time>${esc(durationText)}</time></span>` : "";
    return `<article class="member ${state}" data-name="${name}" data-status="${status}">
      <button class="member-summary" data-act="profile" ${Q.tip(title)}>
        <span class="portrait" data-keep="portrait">${av(name, 28)}</span>
        <span class="member-copy"><span class="member-line"><b class="clip" data-keep="name">${esc(Q.shownName(name))}</b>
          <small class="member-role clip">${esc(role)}</small>${copy}${stamp}</span></span>
      </button>
    </article>`;
  }
  // Somebody at rest: the portrait and the name, behind the quiet line at the end.
  const resting = (name) => `<button class="resting" data-act="profile" data-name="${name}" ${name === "lead" ? 'data-owner="true"' : ""} ${Q.tip([Q.shownName(name), name === "lead" ? "负责人" : "", team[name][1]].filter(Boolean).join(" · "))}>
      ${av(name, 20)}<span class="clip">${esc(Q.shownName(name))}</span>${name === "lead" ? '<span class="resting-owner">负责人</span>' : ""}</button>`;
  // [name, status, options]: the working and waiting rows first; "idle" without a wait rests.
  const roster = () => [
    ["lead", "idle"],
    ["mira", "live"],
    ["kai", "live"],
    ["iris", "idle", { waiting: waits.wakeup }],
    ["otto", "idle", { waiting: waits.process }],
  ];
  const rests = ([, status, options]) => status === "idle" && !options?.waiting;
  // The members tab (features/members/MembersTab.tsx), with the resting ones folded away.
  function members(page) {
    const rows = roster(page);
    const busy = rows.filter((row) => !rests(row)),
      rest = rows.filter(rests);
    const working = rows.filter(([, status]) => status === "live" || status === "busy").length;
    return `<section class="members-tab">
      <header class="members-head"><div class="team-counts"><span${working ? ' data-tone="on"' : ""}>${working} 人在工作</span></div>
        ${btn("添加成员", "recruit", "invite", "ghost mini members-new", `${Q.tip("手动添加成员（通常由负责人按需招募）")}`)}</header>
      <div class="pane" role="group" aria-label="成员"><div class="team-list">
        <div class="team-busy">${busy.map((row) => member(...row)).join("")}</div>
        ${rest.length ? `${Q.quietLine("休息中", rest.length, "rest", false)}<div class="team-rest" hidden>${rest.map(([name]) => resting(name)).join("")}</div>` : ""}
      </div></div>
    </section>`;
  }
  Object.assign(Q, { runs, waits, amount, tokenSum: sum, countHint, duration, elapsed, metrics, usage, workDuration, liveHint, activity, currentActivity, member, resting, members, roster });
})();
