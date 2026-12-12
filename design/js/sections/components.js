// 07 · Components: the six core components in every state, dark and light side by side.
Q.section("components", (el) => {
  const { K } = Q, { T } = K;
  const run = {
    mira: { secs: 761, steps: 23, tokens: 412600, tok: { input: 1840, cache_read: 381200, cache_write: 26300, output: 3260 }, ctx: { used: 96400, size: null }, kind: "edit", obj: "FilesTab.tsx", files: ["FilesTab.tsx", "files.css", "api.ts", "zh-CN/files.json", "en/files.json"], recent: [["read", "FilesTab.tsx", "12:38"], ["cmd", "pnpm typecheck", "12:39"], ["edit", "files.css", "12:40"], ["cmd", "pnpm vitest run files", "12:41"], ["edit", "FilesTab.tsx", "12:41"]] },
    kai: { secs: 2534, steps: 118, tokens: 1310000, tok: { input: 214000, cache_read: 1044000, cache_write: 0, output: 52000 }, ctx: { used: 141000, size: 258400 }, kind: "cmd", obj: "cargo test -p quattro wake", files: ["scheduler.rs", "wake.rs", "store.rs"], recent: [] },
    otto: { last: "12:31", today: 2140000 },
    agy: { secs: 312, steps: 14, tokens: null, ctx: { used: 412000, size: 1000000 }, kind: "web", obj: "Tauri 2 窗口阴影", files: [], recent: [["web", "Tauri 2 窗口阴影", "13:40"], ["read", "window.rs", "13:41"]] },
  };
  const duo = (title, fn, note = "") => `<div class="sub"><h3>${title}</h3></div>
    <div class="duo"><div data-theme="graphite"><span class="cap">深色</span>${fn("graphite")}</div><div data-theme="paper"><span class="cap">浅色</span>${fn("paper")}</div></div>${note ? `<p class="note" style="margin-top:12px">${note}</p>` : ""}`;
  const lbl = (t) => `<div class="statelbl">${t}</div>`;

  const members = () => `${lbl("空闲：一行，右侧留空；悬停才显示今天的 token 和上一轮时间")}<div class="mlist">${K.memberRow(T.otto, "idle", run.otto)}</div>
    ${lbl("工作中：抬起一层，步骤 + 计时 + 步数 + token")}<div class="mlist">${K.memberRow(T.mira, "live", run.mira)}${K.memberRow(T.kai, "live", run.kai)}</div>
    ${lbl("Antigravity 不报告 token：同一个位置显示上下文用了多少")}<div class="mlist">${K.memberRow(T.iris, "live", run.agy, { open: true })}</div>
    ${lbl("展开：这一轮的全部数字、改过的文件、最近五步")}<div class="mlist">${K.memberRow(T.mira, "live", run.mira, { open: true })}</div>
    ${lbl("例外才说话：等你决定 · 失败 · 暂停")}<div class="mlist">${K.memberRow(T.lead, "ask")}${K.memberRow(T.vic, "err")}${K.memberRow(T.iris, "paused")}</div>`;

  const cards = () => `${lbl("进行中：负责人头像带工作弧，第二行是他此刻在做的事")}${K.taskCard({ id: 104, title: "资料库页签：浏览、编辑、恢复旧版本", owners: ["mira"], liveOwner: "mira", live: { kind: "edit", obj: "LibraryTab.tsx", secs: 761 }, age: "40 分钟" })}
    ${lbl("父卡：分段进度 + 子任务在凹槽里")}${K.taskCard({ id: 88, title: "从另一台电脑使用群：lead 知道，文件能送到老板手上", owners: ["kai", "mira"], liveOwner: "mira", subs: [{ id: 89, title: "叫醒时标明老板在哪台电脑", owner: "kai", done: true }, { id: 90, title: "客机上图片、链接和附件能打开", owner: "mira", done: true }, { id: 94, title: "文件预览：下载到这台电脑并打开", owner: "mira", live: true }, { id: 93, title: "daemon：原始文件字节", owner: "kai" }], age: "2 小时" })}
    ${lbl("待开始 · 等别的卡 · 受阻 · 待你决定")}${K.taskCard({ id: 99, title: "一键合并：合并、关卡、删工作副本", owners: ["otto"], wait: 98, age: "5 分钟" })}${K.taskCard({ id: 108, title: "内存分页池泄漏：定位原因并修复", owners: ["vic"], flags: ["needs"], age: "12 分钟" })}
    ${lbl("已完成：退成一行")}${K.taskCard({ id: 97, title: "群资料库后台", stage: "done", age: "12:47" })}`;

  const rows = () => `<div class="list" style="display:grid;gap:2px;max-width:232px">${[
    { name: "quattro", mark: "QU", on: true, live: true },
    { name: "Shun", mark: "SH", needs: 1 },
    { name: "comfyui-test", mark: "CT", unread: 83, at: true },
    { name: "figurine", mark: "FI", unread: 12, live: true },
    { name: "dissertation", mark: "DI" },
  ].map(K.groupRow).join("")}</div>`;

  const msgs = () => `<div class="conv" style="padding:0">
    ${K.msg("kai", `<p>${K.cref(98, "叫醒我：定时或条件满足时", "stage-active")} 写完了，<code>cargo test</code> 85 项全过，双 daemon 实测两种叫醒都只叫醒本人。</p>`, { time: "13:17", run: { steps: 118, tokens: 1310000, files: 6, secs: 2534 } })}
    ${K.boss("好，合进去吧。", ["lead"])}
    ${K.sys("stage-done", `<b>lead</b> 合并了 #98，工作副本已删`)}
    ${K.msg("mira", `<p>${K.mention("lead")} #104 的页签做完了，截图在下面。</p>`, { time: "13:20", run: { steps: 23, tokens: 41200, files: 5, secs: 761, recent: run.mira.recent }, runOpen: true })}
  </div>`;

  const asks = () => `${K.ask({ from: "lead", time: "13:09", q: "内存泄漏基本查清：是 Windows 这个版本的内核问题，还差 10 分钟的确认测试。怎么做？", opts: [["A", "先做 10 分钟确认测试，再问你要不要长期修", true], ["B", "确认后直接装上长期修法"], ["C", "不改设置，定期重启电脑"]], picked: "A" })}
    ${lbl("答复后：收成一行，选项不再占地方")}${K.ask({ done: "A", doneText: "先做 10 分钟确认测试", doneAt: "13:10" })}`;

  const comps = () => `${lbl("空")}${K.composer({ state: "empty" })}
    ${lbl("输入中：上方一行写明发给谁")}${K.composer({ state: "typing", text: "把任务卡的进度条改细一点，然后让 ", to: [] })}
    ${lbl("@ 提到：收件人随之更新；正在工作的成员标出来")}<div style="position:relative;padding-top:250px">${K.composer({ state: "mention", text: "让 @mi", pick: [["mira", 2, "live"], ["kai", 0, "live"], ["iris", 0, ""]], to: [] })}</div>
    ${lbl("附件：上传进度是一圈细环，失败就地重试")}${K.composer({ state: "attach", text: "看下这两个文件", to: ["mira"], atts: [{ name: "screenshot.png", size: "207 KB", img: "linear-gradient(135deg,#5b6472,#2b3038)" }, { name: "notes.md", p: 0.62 }] })}`;

  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>07</i>组件</span><div><h2>核心组件</h2>
      <p>布局不动，提升的是每个组件本身：<b>信息补齐</b>（步数、token、计时、此刻在做什么、发给谁），<b>排版</b>（数字等宽、数字重单位轻、动词浅宾语深），<b>状态</b>（正常不出声，例外才说话）。每个状态左右并排给出深浅两套主题。</p></div></div>
    ${duo("成员行", members, "工作弧取代原来的琥珀忙碌角标：琥珀只留给“等你决定”。计时每秒走动；步数和 token 变化时数字逐位滚动。角色太长就截断，名字从不截断。")}
    ${duo("任务卡", cards)}
    ${duo("群行（侧栏）", rows, "群里有人在工作，群标记外就有一圈慢慢转的细弧；未读是中性灰数字，@ 是描边，琥珀只给待你决定。选中的行抬起一层。")}
    ${duo("消息与这一轮的足迹", msgs, "成员结束一轮时，最后一条消息下面有一行很淡的足迹：步数 · token · 改了几个文件 · 用时。点开是这一轮的步骤。")}
    ${duo("决定卡", asks, "问题里的选项变成真正的按钮，建议项用文字“建议”标出。选中后主按钮写明“选 A”；也可以在输入框里自由回复。")}
    ${duo("输入框", comps)}`;
}, () => { Q.K.tickClocks(document.getElementById("components")); });
