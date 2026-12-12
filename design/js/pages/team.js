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
  function member(name, status = "idle", open = false, run = runs[name]) {
    const role = team[name][1],
      live = status === "live",
      busy = status === "busy";
    const special = {
      error: `<span class="line alert">${i("warning", 14)}连接中断</span>`,
      stopped: "已停止",
      wake: `${i("wake", 15)}16:30 叫醒`,
      process: `${i("process", 15)}1 个程序`,
      needs: `<span class="line attention">${i("beacon", 15)}待你决定</span>`,
      busy: "正在准备",
      idle: "",
    };
    return `<article class="member ${live || busy ? "working" : ""} ${open ? "open" : ""}" data-name="${name}">
      <button class="member-summary" data-act="${live ? "expand" : "profile"}" ${live ? `aria-expanded="${open}"` : ""} title="${name} · ${role} · ${team[name][3]}">
        <span class="portrait">${av(name, 32)}</span>
        <span class="fill stack">
          <span class="line"><b class="clip">${name}</b>
          ${live ? metrics(run) : `<span class="clip dim fill">${role}</span><span class="meta line">${special[status]}</span>`}</span>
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
  const members = (open) => `<div class="team-list">
    <div class="line section-title"><div class="line section-caption"><h3>成员</h3><small class="fill">2 人工作中</small><small>5 人</small></div>${tool("plus", "添加成员", "recruit", "mini")}</div>
    ${member("lead")}${member("mira", "live", open)}${member("kai", "live")}${member("iris", "wake")}${member("otto", "process")}
  </div>`;
  Object.assign(Q, { runs, amount, duration, metrics, usage, activity, member, members });
})();
