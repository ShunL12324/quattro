// 11 · Pages: the final screens at real size (1440 × 900), in both themes, built from the kit.
(() => {
  const { I } = Q;
  const K = () => Q.K;

  // ------------------------------------------------------------------ shared data
  const RUN = {
    mira: { secs: 761, steps: 23, tokens: 412600, tok: { input: 1840, cache_read: 381200, cache_write: 26300, output: 3260 }, ctx: { used: 96400, size: null }, kind: "edit", obj: "LibraryTab.tsx", files: ["LibraryTab.tsx", "library.css", "api.ts", "zh-CN/library.json", "en/library.json"], recent: [["read", "GroupLibrary.tsx", "13:38"], ["cmd", "pnpm typecheck", "13:39"], ["edit", "library.css", "13:40"], ["cmd", "pnpm vitest run library", "13:41"], ["edit", "LibraryTab.tsx", "13:41"]] },
    kai: { secs: 2534, steps: 118, tokens: 1310000, tok: { input: 214000, cache_read: 1044000, cache_write: 0, output: 52000 }, ctx: { used: 141000, size: 258400 }, kind: "cmd", obj: "cargo test -p quattro wake", files: ["scheduler.rs", "wake.rs", "store.rs", "cli.rs", "playbook.md", "api.rs"], recent: [["edit", "scheduler.rs", "13:31"], ["cmd", "cargo clippy -D warnings", "13:33"], ["read", "store.rs", "13:34"], ["edit", "wake.rs", "13:35"], ["cmd", "cargo test -p quattro wake", "13:36"]] },
    vic: { secs: 1220, steps: 57, tokens: 286000, tok: { input: 5200, cache_read: 262000, cache_write: 12800, output: 6000 }, ctx: { used: 71000, size: null }, kind: "cmd", obj: "leaktest4.ps1 -N 1500", files: [], recent: [] },
    otto: { last: "13:10", today: 2140000 },
    lead: { last: "13:20", today: 3870000 },
    iris: { last: "13:00", today: 5120000 },
  };
  const members = (opts = {}) => {
    const { T, memberRow } = K();
    const st = { lead: "idle", mira: "live", kai: "live", otto: "idle", iris: "idle", vic: "live", ...opts.state };
    const rows = ["lead", "mira", "kai", "otto", "iris", "vic"].map((n) => memberRow(T[n], st[n], RUN[n], { open: opts.open === n })).join("");
    const live = Object.values(st).filter((s) => s === "live").length;
    return `<div class="pnl-sec"><div class="pnl-head">${I("team", 16)}<h3>成员</h3><span class="cnt">6</span><span class="grow"></span>${live ? `<span class="mx"><b>${live}</b>位在工作</span>` : ""}<button class="icon-btn icon-btn--sm">${I("plus", 14)}</button></div><div class="mlist">${rows}</div></div>`;
  };
  const board = () => {
    const { taskCard } = K();
    const head = (ic, t, n, open = true) => `<div class="stage-head">${I(ic, 14)}<h4>${t}</h4><span class="cnt">${n}</span>${I(open ? "chevron-down" : "chevron-right", 14)}</div>`;
    return `${head("stage-queued", "待开始", 1)}${taskCard({ id: 99, title: "一键合并：合并、关卡、删工作副本", owners: ["otto"], wait: 98, age: "5 分钟" })}
      ${head("stage-active", "进行中", 3)}${taskCard({ id: 104, title: "资料库页签：浏览、编辑、恢复旧版本", owners: ["mira"], liveOwner: "mira", live: { kind: "edit", obj: "LibraryTab.tsx" }, age: "40 分钟" })}
      ${taskCard({ id: 98, title: "叫醒我：定时或条件满足时叫醒成员", owners: ["kai"], liveOwner: "kai", live: { kind: "cmd", obj: "cargo test -p quattro wake" }, age: "1 小时" })}
      ${taskCard({ id: 108, title: "内存分页池泄漏：定位原因并修复", owners: ["vic"], liveOwner: "vic", flags: ["needs"], age: "52 分钟" })}
      ${head("stage-done", "已完成", 41, false)}`;
  };
  const panel = (opts = {}) => `<aside class="pnl">${members(opts)}${K().tabs(opts.tab ?? 0)}<div class="pnl-body">${opts.body ?? board()}</div></aside>`;

  /** answered: the decision has been taken (pages that come later in the afternoon). */
  const chat = (answered = false) => {
    const { msg, boss, sys, cref, mention, ask } = K();
    return `<div class="conv">
      <div class="day">今天</div>
      ${msg("lead", `<p>四份设计我都审过了：跨群对话、群资料库、一键合并、建卡自动通知。你点头后各自开工。</p>`, { time: "12:03" })}
      ${boss("ok")}
      ${sys("stage-active", `<b>lead</b> 建了 ${cref(96, "跨群对话", "stage-active")} ${cref(97, "群资料库", "stage-active")}，分给 <b>kai</b> 和 <b>otto</b>`)}
      ${msg("kai", `<p>${cref(96, "跨群 lead 对话 + 一次发多人多群多文件", "stage-done")} 做完了。两台 quattro 互连实测：两个方向都送到；对方关着时先存着，开了再送，不重复。</p><p><code>cargo test</code> 72 项全过，clippy 无警告。</p>`, { time: "12:31", run: { steps: 142, tokens: 1720000, files: 9, secs: 3120 } })}
      ${msg("mira", `<p>${mention("lead")} ${cref(103, "跨群消息的来自 / 发给标签", "stage-done")} 好了，三张截图在卡里。</p>`, { time: "12:52", run: { steps: 38, tokens: 74800, files: 4, secs: 1105 } })}
      ${boss("内存这边看的如何了？", ["lead"])}
      ${msg("lead", `<p>内存泄漏基本查清：不是 Codex 沙盒，是 Windows 这个版本的内核问题，每启动一个程序漏一个登录令牌。还差一个 10 分钟的确认测试。</p>`, { time: "13:09" })}
      <div class="m same"><span class="pv pv--32"></span><div class="mb">${answered ? ask({ done: "A", doneText: "先做 10 分钟确认测试", doneAt: "13:10" }) : ask({ from: "lead", time: "13:09", q: "怎么做？", opts: [["A", "先做 10 分钟确认测试，确认后再问你要不要长期修", true], ["B", "确认后直接装上长期修法，不用再问"], ["C", "不改设置，定期重启电脑"]] })}</div></div>
      <div class="typing2" style="padding-left:44px"><span class="dots"><i></i><i></i><i></i></span><b style="color:var(--text-2);font-weight:500">vic</b> 正在测试</div>
    </div>`.replace(answered ? /<div class="typing2"[^]*?正在测试<\/div>/ : /$^/, answered ? `${msg("lead", `<p>好，让 vic 现在做 10 分钟确认测试（只临时改、测完改回），有结果再问你要不要长期修。</p>`, { time: "13:11" })}` : "");
  };

  const mainCol = (o = {}) => `<section class="main3">${K().ghead(o.group, o.waiting ?? (o.answered ? 0 : 1))}<div class="scroll3">${o.chat ?? chat(o.answered)}</div>${K().composer(o.composer ?? { state: "empty" })}</section>`;

  // ------------------------------------------------------------------ pages
  const P = {};
  P.chat = (theme) => K().app({ theme, main: mainCol(), panel: panel({ state: { lead: "ask" } }) });
  P.member = (theme) => K().app({ theme, main: mainCol({ composer: { state: "typing", text: `${K().mention("mira")} 资料页的空状态也做一下`, to: ["mira"] } }), panel: panel({ open: "mira", body: board().split('<div class="stage-head">').slice(0, 3).join('<div class="stage-head">') }) });

  P.detail = (theme) => {
    const { T, pv, step } = K();
    const sub = (id, t, owner, st) => `<div class="stk ${st === "done" ? "is-done" : ""}">${I(st === "done" ? "stage-done" : st === "live" ? "stage-active" : "stage-queued", 14)}<span class="sid">#${id}</span><span class="ell">${t}</span>${pv(T[owner], 20, st === "live" ? "live" : "")}</div>`;
    const body = `<div class="dsheet" style="margin:-6px -10px -12px"><div class="dh"><button class="icon-btn icon-btn--sm">${I("reply", 14)}</button>返回任务<span class="grow"></span><span class="id">#88</span></div>
      <div class="db"><h3>从另一台电脑使用群：lead 知道，文件能送到老板手上</h3>
        <div class="kv"><span class="k">负责人</span><span class="v">${pv(T.kai, 20)}kai ${pv(T.mira, 20, "live")}mira</span>
          <span class="k">阶段</span><span class="v">${I("stage-active", 14)}进行中<span class="t4">· 2 小时</span></span>
          <span class="k">进度</span><span class="v"><span class="segs"><i class="on"></i><i class="on"></i><i class="live"></i><i></i></span><span class="frac">2/4</span></span>
          <span class="k">这几轮</span><span class="v"><span class="mxs"><span class="mx"><b>214</b>步</span><span class="mx"><b>2.41M</b>token</span><span class="mx"><b>17</b>个文件</span></span></span></div>
        <div class="blk-title">子任务</div><div class="stks" style="margin:0">${sub(89, "叫醒时标明老板在哪台电脑", "kai", "done")}${sub(90, "客机上图片、链接和附件能打开", "mira", "done")}${sub(94, "文件预览：下载到这台电脑并打开", "mira", "live")}${sub(93, "daemon：原始文件字节", "kai")}</div>
        <div class="blk-title">说明</div><div class="prose"><p>老板从另一台电脑发消息时，成员要知道，并且只通过聊天发文件，不让他去点这台电脑上的路径。</p><p>聊天里的图片、文件链接和附件：在客机上下载到“下载”文件夹并用系统程序打开。</p></div>
        <div class="blk-title">mira 此刻</div>${step("edit", "FilesTab.tsx")}
      </div></div>`;
    return K().app({ theme, main: mainCol(), panel: `<aside class="pnl" style="grid-template-rows:minmax(0,1fr)"><div class="pnl-body" style="padding:6px 10px 12px">${body}</div></aside>` });
  };

  P.library = (theme) => {
    const { T } = K();
    const doc = (name, sum, who, when, ic = "file") => `<div class="ldoc">${I(ic, 16)}<span class="dn">${name}</span><span class="dw">${Q.K.pv(T[who], 16)}${who} · ${when}</span><span class="ds">${sum}</span></div>`;
    const body = `<div style="display:flex;gap:6px;align-items:center;margin-bottom:4px"><div class="search" style="flex:1;display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border-radius:10px;background:var(--surface-sunken);color:var(--text-4);font-size:13px">${I("search", 14)}搜索资料</div><button class="btn btn--sm">${I("plus", 14)}新建</button></div>
      <div class="blk-title" style="padding:6px 10px 0">决定与规矩</div>
      ${doc("审美.md", "平、柔、冷灰；琥珀只给“需要你”；不要侧边色条", "iris", "今天 13:20", "theme")}
      ${doc("发版流程.md", "打 tag → GitHub 构建 → 发布 → Mac 和 Windows 点更新", "lead", "昨天")}
      ${doc("决定 · 内存泄漏.md", "选 A：先做 10 分钟确认测试，确认后再问是否长期修", "lead", "13:10")}
      <div class="blk-title" style="padding:10px 10px 0">机器</div>
      ${doc("Mac 怎么连.md", "ssh mac · 192.168.0.106 · Bonjour 广播，远程控制端口 47822", "kai", "12月11日", "terminal")}
      ${doc("这台电脑.md", "Windows 11 26200 · 32 GB · 内核令牌泄漏，见 #108", "vic", "13:12", "terminal")}
      <div class="blk-title" style="padding:10px 10px 0">参考</div>
      ${doc("Codex 事件.md", "app-server 的 item/started、tokenUsage/updated 字段", "otto", "12月10日", "link")}`;
    return K().app({ theme, main: mainCol({ answered: true }), panel: panel({ tab: 3, body, state: { mira: "live", kai: "idle", vic: "idle" } }) });
  };

  P.files = (theme) => {
    const tr = (ic, name, sz = "", on = false, ind = 0) => `<div class="tr ${on ? "on" : ""}" style="padding-left:${8 + ind * 16}px">${I(ind ? "chevron-right" : "chevron-down", 12)}${I(ic, 14)}<span class="ell">${name}</span><span class="sz">${sz}</span></div>`;
    const leaf = (name, sz, ind, on) => `<div class="tr ${on ? "on" : ""}" style="padding-left:${8 + ind * 16}px;grid-template-columns:12px auto minmax(0,1fr) auto"><span></span>${I("file", 14)}<span class="ell">${name}</span><span class="sz">${sz}</span></div>`;
    const body = `<div class="tree">${tr("folder", "apps")}${tr("folder", "crates")}${tr("folder", "design")}${leaf("README.md", "4.2 KB", 0, true)}${leaf("Cargo.toml", "612 B", 0)}${leaf("rustfmt.toml", "48 B", 0)}</div>
      <div style="margin-top:8px;border-radius:14px;background:var(--surface-raised);padding:14px 16px;display:grid;gap:8px"><div style="display:flex;align-items:center;gap:8px">${I("file", 14)}<b style="font-weight:600">README.md</b><span class="sz t4" style="font-size:12px">4.2 KB</span><span class="grow"></span><button class="btn btn--sm btn--ghost">${I("external", 14)}打开</button></div>
      <div class="prose" style="font-size:13px;line-height:21px"><p><b>Quattro</b> 是一个桌面应用：一个人和一支 AI 小组在群里协作。</p><p>apps/gui 是界面（Tauri + React），crates/quattro 是后台 daemon。</p></div></div>`;
    return K().app({ theme, main: mainCol({ answered: true }), panel: panel({ tab: 2, body, state: { kai: "idle" } }) });
  };

  P.ask = (theme) => {
    const { msg, boss, ask } = K();
    const conv = `<div class="conv"><div class="day">今天</div>
      ${msg("lead", `<p>WSL 卡住了：<code>wsl --shutdown</code> 一直不返回，要重启它的服务需要管理员权限，dev 现在没有。</p>`, { time: "11:38" })}
      <div class="m same"><span class="pv pv--32"></span><div class="mb">${ask({ from: "lead", time: "11:38", q: "怎么处理？", opts: [["A", "让 dev 用 sudo 重启 WSL 服务，你只在弹出的窗口点一次“是”", true], ["B", "你自己在管理员 PowerShell 里执行"], ["C", "先不管，重启电脑时再说"]], picked: "A" })}</div></div></div>`;
    const groups = K().GROUPS.map((g) => g.name === "Shun" ? { ...g } : g);
    return K().app({ theme, active: "Shun", groups, main: mainCol({ group: { name: "Shun", mark: "SH", path: "C:\\Users\\Shun" }, chat: conv, waiting: 1 }), panel: panel({ state: { lead: "ask", mira: "idle", kai: "idle", vic: "idle" }, body: `<div class="stage-head">${I("stage-queued", 14)}<h4>待开始</h4><span class="cnt">0</span></div><div class="stage-empty">${I("plus", 14)}没有排队的任务</div><div class="stage-head">${I("stage-active", 14)}<h4>进行中</h4><span class="cnt">1</span></div>${K().taskCard({ id: 6, title: "重启卡住的 WSL", owners: ["lead"], flags: ["needs"], age: "3 分钟" })}` }) });
  };

  P.settings = (theme) => {
    const dialog = `<div class="sdlg"><div class="box"><nav class="nav"><h4>设置</h4>
        <a>${I("theme", 14)}外观</a><a>${I("bell", 14)}通知</a><a>${I("terminal", 14)}引擎</a><a>${I("chat", 14)}消息通道</a><a class="on">${I("link", 14)}远程控制</a><a>${I("retry", 14)}更新</a></nav>
      <div class="pane"><h3>远程控制</h3>
        <div class="blk-title">这台电脑</div>
        <div class="sgrp"><div class="srow"><span><div class="st">允许其他电脑使用这台电脑上的群</div><div class="sd">同一个 Wi-Fi 里的电脑，输入加入码后可以用这里的群</div></span><button class="switch on" data-switch="1"><span class="knob"></span></button></div>
          <div class="srow"><span><div class="st">加入码</div><div class="sd">10 分钟内有效，用过一次就失效</div></span><span style="display:flex;gap:8px;align-items:center"><span class="code-box">K7QM-42XD</span><button class="btn btn--sm">${I("copy", 14)}复制</button></span></div>
          <div class="dev">${I("person", 16)}<span><div class="dn">Shun’s MacBook Pro</div><div class="dd">今天 11:09 起 · 正在使用 2 个群</div></span><button class="btn btn--sm btn--ghost">撤销</button></div></div>
        <div class="blk-title">使用另一台电脑上的群</div>
        <div class="sgrp"><div class="dev">${I("link", 16)}<span><div class="dn">SHUN-NUC</div><div class="dd">192.168.0.101 · 已连接</div></span><button class="btn btn--sm btn--ghost">忘记</button></div>
          <div class="srow"><span><div class="st">附近的电脑</div><div class="sd">没有找到？输入对方显示的地址</div></span><button class="btn btn--sm">${I("plus", 14)}连接</button></div></div>
      </div></div></div>`;
    return K().app({ theme, main: mainCol(), panel: panel(), dialog });
  };

  P.hello = (theme) => {
    const main = `<section class="main3" style="grid-template-rows:minmax(0,1fr)"><div class="hello"><div id="helloMark-${theme}">${QLogo.mark({ size: 64 })}</div><h2>先建一个群</h2><p>一个群对应一个项目文件夹。负责人会按需要招募成员；你只说要什么。</p><button class="btn btn--primary">${I("plus", 16)}新建群</button></div></section>`;
    return K().app({ theme, active: "", groups: [], main });
  };

  const LIST = [
    ["chat", "A · 群对话：成员在工作，一个决定在等你", "主界面：左边群，中间对话，右边成员和任务。工作中的成员一眼能看到在做什么、跑了多久、多少步、多少 token。"],
    ["member", "B · 展开一位成员", "点工作中的成员，原地展开这一轮：全部数字、改过的文件、最近五步。输入框里 @ 了谁，上方就写着发给谁。"],
    ["detail", "C · 任务详情", "点任务卡，侧栏换成详情：负责人、阶段、子任务进度，以及这几轮一共花了多少步和 token。"],
    ["ask", "D · 待你决定", "侧栏群行、群头、成员行、任务卡都用同一种琥珀；问题的选项是按钮。"],
    ["library", "E · 资料页签", "群资料库：决定、规矩、机器信息。每条一行摘要，写明谁、什么时候改的。"],
    ["files", "F · 文件页签", "文件树和预览在侧栏里，对话不被挤走。"],
    ["settings", "G · 设置 · 远程控制", "两件事分开写：别人用我的群；我用别人的群。"],
    ["hello", "H · 首次启动", "没有群的时候只有一件事可做。"],
  ];

  Q.section("pages", (el) => {
    el.innerHTML = `<div class="sec-head"><span class="label num"><i>11</i>页面</span><div><h2>页面</h2>
      <p>真实尺寸 1440 × 900，用上面的组件拼成，每页深浅两套。布局和现在的 app 一致：群栏、对话、侧栏（成员 + 页签）。变的是每个组件的质感和信息。</p></div></div>
      ${LIST.map(([id, t, note]) => `<div class="sub"><h3>${t}</h3></div><p class="note" style="margin:-6px 0 14px">${note}</p>
        <div class="grid" style="gap:18px"><div class="app-fit" data-page="${id}" data-theme-wrap="graphite">${P[id]("graphite")}</div><div class="app-fit" data-page="${id}">${P[id]("paper")}</div></div>`).join("")}`;
  }, () => { Q.K.fitApps(); addEventListener("resize", Q.K.fitApps); document.fonts?.ready.then(Q.K.fitApps); Q.K.tickClocks(document.getElementById("pages")); });

  Q.P = P;
})();
