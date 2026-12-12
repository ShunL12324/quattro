// 09 · Motion system: tokens, rules, and the key moments played live (each has a replay).
(() => {
  const { animate, $, $$, I, SPRING, wait } = Q;
  const K = () => Q.K;
  const enter = { duration: 0.22, ease: [0.05, 0.7, 0.1, 1] };
  const exit = { duration: 0.13, ease: [0.3, 0, 0.8, 0.15] };

  /** Animates an element's height from what it was to what it becomes after `change()`. */
  async function morph(el, change, spring = SPRING.gentle) {
    const h0 = el.offsetHeight; change(); const h1 = el.offsetHeight;
    el.style.overflow = "hidden";
    await animate(el, { height: [h0, h1] }, spring).finished;
    el.style.height = ""; el.style.overflow = "";
  }
  /** FLIP: moves `el` into `parent` (before `ref`) and glides it from where it was. */
  async function glide(el, parent, ref = null) {
    const a = el.getBoundingClientRect(); parent.insertBefore(el, ref); const b = el.getBoundingClientRect();
    const s = el.closest(".app")?.style.transform.match(/scale\(([\d.]+)\)/)?.[1] || 1;
    await animate(el, { x: [(a.left - b.left) / s, 0], y: [(a.top - b.top) / s, 0] }, SPRING.snappy).finished;
  }

  // ------------------------------------------------------------------ 1 · a member's turn
  const M = { mira: { secs: 0, steps: 0, tokens: 0, kind: "read", obj: "LibraryTab.tsx" } };
  const SEQ = [["read", "LibraryTab.tsx"], ["edit", "library.css"], ["cmd", "pnpm typecheck"], ["edit", "LibraryTab.tsx"], ["cmd", "pnpm vitest run library"]];
  async function memberTurn(host) {
    const { T, memberRow, roll, tok, step } = K();
    host.innerHTML = `<div class="mlist" style="max-width:344px">${memberRow(T.lead, "idle", {})}<div class="slot">${memberRow(T.mira, "idle", {})}</div>${memberRow(T.otto, "idle", {})}</div>`;
    const slot = $(".slot", host);
    await wait(700);
    // start: the row lifts (plate + height), the orbit appears, the step line rises in
    await morph(slot, () => (slot.innerHTML = memberRow(T.mira, "live", { secs: 0, steps: 0, tokens: 0, kind: "read", obj: "LibraryTab.tsx" })));
    const row = $(".mrow", slot), line2 = $(".line2", row), clock = $(".clock", row);
    animate(row, { backgroundColor: ["rgba(0,0,0,0)", getComputedStyle(row).backgroundColor] }, { duration: 0.14 });
    animate($(".arc", row), { opacity: [0, 1] }, { duration: 0.22, delay: 0.04 });
    animate(line2, { opacity: [0, 1], y: [4, 0] }, { ...enter, delay: 0.08 });
    // counters tick; each new step swaps in from below
    let steps = 0, tokens = 0, secs = 0;
    for (let i = 0; i < 14; i++) {
      await wait(420);
      secs += 7; clock.innerHTML = K().clock(secs);
      tokens += 1800 + Math.round(Math.random() * 2600);
      roll($("[data-roll=tokens]", row), tok(tokens));
      if (i % 3 === 0) {
        steps += 1 + (i % 2); roll($("[data-roll=steps]", row), steps);
        const [k, o] = SEQ[(i / 3) % SEQ.length | 0], old = $(".step", line2);
        await animate(old, { opacity: 0, y: -4 }, exit).finished;
        old.outerHTML = step(k, o); animate($(".step", line2), { opacity: [0, 1], y: [4, 0] }, enter);
      }
    }
    await wait(500);
    // finish: the orbit runs closed, then everything settles back to one quiet line
    const rect = $(".arc rect", row);
    rect.animate([{ strokeDasharray: "24 76" }, { strokeDasharray: "100 0" }], { duration: 360, easing: "cubic-bezier(.2,0,0,1)", fill: "forwards" });
    await wait(420);
    animate($(".arc", row), { opacity: 0 }, { duration: 0.22 });
    await animate(line2, { opacity: 0 }, exit).finished;
    await morph(slot, () => (slot.innerHTML = memberRow(T.mira, "idle", { last: "13:42", steps, tokens })));
    const hint = $(".hint", slot);
    hint.style.transition = "none"; animate(hint, { opacity: [0, 1, 1, 0], x: [4, 0, 0, 0] }, { duration: 2.4, times: [0, 0.12, 0.8, 1] });
  }

  // ------------------------------------------------------------------ 2 · a message arrives
  async function arrive(host) {
    const { msg, boss } = K();
    host.innerHTML = `<div class="conv" style="padding:0;max-width:640px;justify-content:flex-end;min-height:330px">${boss("资料页的空状态也做一下", ["mira"])}<div class="typing2" style="padding-left:44px"><span class="dots"><i></i><i></i><i></i></span><b style="color:var(--text-2);font-weight:500">mira</b> 正在输入</div></div>`;
    const conv = $(".conv", host);
    await wait(1400);
    const typing = $(".typing2", conv);
    await animate(typing, { opacity: 0 }, exit).finished; typing.remove();
    const tmp = document.createElement("div");
    tmp.innerHTML = msg("mira", `<p>好了：没有资料时显示一句说明和“新建”按钮，按钮旁边是从聊天附件存入的入口。</p>`, { time: "13:44", run: { steps: 9, tokens: 18400, files: 2, secs: 214 } });
    const m = tmp.firstElementChild; conv.append(m);
    // the author leads, the words follow 40ms later, the footprint last
    animate($(".pv", m), { opacity: [0, 1], scale: [0.9, 1] }, SPRING.pop);
    animate($(".head", m), { opacity: [0, 1], y: [4, 0] }, enter);
    animate($(".body", m), { opacity: [0, 1], y: [4, 0] }, { ...enter, delay: 0.04 });
    animate($(".foot", m), { opacity: [0, 1] }, { duration: 0.22, delay: 0.16 });
  }

  // ------------------------------------------------------------------ 3 · a card changes stage
  async function stageMove(host) {
    const { taskCard, roll } = K();
    const head = (ic, t, n, id) => `<div class="stage-head">${I(ic, 14)}<h4>${t}</h4><span class="cnt" id="${id}">${n}</span></div>`;
    host.innerHTML = `<div style="max-width:344px;display:grid;gap:6px">${head("stage-queued", "待开始", 2, "cq")}<div class="stg" id="sq" style="display:grid;gap:6px">${taskCard({ id: 99, title: "一键合并：合并、关卡、删工作副本", owners: ["otto"], age: "5 分钟" })}${taskCard({ id: 101, title: "成员开的程序有登记", owners: ["otto"], wait: 99, age: "8 分钟" })}</div>${head("stage-active", "进行中", 1, "ca")}<div class="stg" id="sa" style="display:grid;gap:6px">${taskCard({ id: 104, title: "资料库页签：浏览、编辑、恢复旧版本", owners: ["mira"], liveOwner: "mira", live: { kind: "edit", obj: "LibraryTab.tsx" }, age: "40 分钟" })}</div></div>`;
    await wait(900);
    const card = $("[data-card='99']", host);
    // the card glides to the top of 进行中; the counts roll; then its owner starts
    await glide(card, $("#sa", host), $("#sa", host).firstChild);
    roll($("#cq", host), 1); roll($("#ca", host), 2);
    await wait(240);
    const fresh = document.createElement("div");
    fresh.innerHTML = taskCard({ id: 99, title: "一键合并：合并、关卡、删工作副本", owners: ["otto"], liveOwner: "otto", live: { kind: "read", obj: "merge.rs" }, age: "刚刚" });
    await morph(card, () => { card.innerHTML = fresh.firstElementChild.innerHTML; });
    animate($(".live", card), { opacity: [0, 1], y: [4, 0] }, enter);
    await wait(700);
    // its dependant is no longer waiting: the wait flag leaves
    const flag = $("[data-card='101'] .flag--wait", host);
    await animate(flag, { opacity: 0, scale: 0.9 }, exit).finished; flag.remove();
  }

  // ------------------------------------------------------------------ 4 · a decision answered
  async function answer(host) {
    const { ask, groupRow } = K();
    host.innerHTML = `<div style="display:grid;grid-template-columns:232px minmax(0,1fr);gap:24px;align-items:start">
      <div class="list" style="display:grid;gap:2px">${groupRow({ name: "Shun", mark: "SH", needs: 1, on: true })}${groupRow({ name: "quattro", mark: "QU", live: true })}</div>
      <div class="slot">${ask({ from: "lead", time: "13:09", q: "内存泄漏基本查清，还差 10 分钟的确认测试。怎么做？", opts: [["A", "先做 10 分钟确认测试，再问你要不要长期修", true], ["B", "确认后直接装上长期修法"], ["C", "不改设置，定期重启电脑"]] })}</div></div>`;
    const slot = $(".slot", host);
    await wait(900);
    const a = $("[data-opt=A]", slot);
    a.classList.add("is-picked"); animate($(".key", a), { scale: [0.8, 1] }, SPRING.pop);
    // the send button appears only once something is picked, and says what it will send
    $(".acts", slot).insertAdjacentHTML("afterbegin", `<button class="btn btn--sm btn--primary">${I("send", 14)}选 A</button>`);
    const btn = $(".acts .btn--primary", slot);
    animate(btn, { opacity: [0, 1], scale: [0.9, 1] }, SPRING.pop);
    await wait(900);
    await animate(btn, { y: 1 }, { duration: 0.04 }).finished; animate(btn, { y: 0 }, { duration: 0.16 });
    // the other options step back, then the card folds to the answer (the slowest move on purpose)
    $$(".opt:not(.is-picked)", slot).forEach((o) => animate(o, { opacity: 0.3 }, { duration: 0.14 }));
    await wait(200);
    await morph(slot, () => (slot.innerHTML = ask({ done: "A", doneText: "先做 10 分钟确认测试", doneAt: "13:10" })), { type: "spring", visualDuration: 0.56, bounce: 0 });
    animate($(".ask-done", slot), { opacity: [0, 1], y: [4, 0] }, enter);
    animate($(".ask-done .i", slot), { scale: [0.6, 1] }, { ...SPRING.pop, delay: 0.06 });
    const pill = $(".pill--needs", host);
    await animate(pill, { scale: [1, 0.6], opacity: [1, 0] }, { duration: 0.18 }).finished; pill.remove();
  }

  // ------------------------------------------------------------------ 5 · detail opens in the panel
  async function detail(host) {
    const { taskCard, tabs, T, pv } = K();
    host.innerHTML = `<div class="pnl" style="width:344px;height:420px;border-radius:18px;overflow:hidden;position:relative;border:0">${tabs(0)}<div class="pnl-body" id="dl">${taskCard({ id: 88, title: "从另一台电脑使用群：lead 知道，文件能送到老板手上", owners: ["kai", "mira"], subs: [{ id: 89, title: "叫醒时标明老板在哪台电脑", owner: "kai", done: true }, { id: 94, title: "文件预览：下载并打开", owner: "mira", live: true }] })}${taskCard({ id: 104, title: "资料库页签", owners: ["mira"] })}</div></div>`;
    const pnl = $(".pnl", host); Q.hydrate(pnl);
    await wait(800);
    const card = $("[data-card='88']", pnl);
    animate(card, { backgroundColor: [getComputedStyle(card).backgroundColor, "var(--surface-hover)"] }, { duration: 0.09 });
    await wait(160);
    const sheet = document.createElement("div");
    sheet.className = "dsheet"; sheet.style.cssText = "position:absolute;inset:0;z-index:20";
    sheet.innerHTML = `<div class="dh"><button class="icon-btn icon-btn--sm">${I("reply", 14)}</button>返回任务<span class="grow"></span>#88</div><div class="db"><h3>从另一台电脑使用群</h3><div class="kv"><span class="k">负责人</span><span class="v">${pv(T.kai, 20)}kai ${pv(T.mira, 20, "live")}mira</span><span class="k">进度</span><span class="v"><span class="segs"><i class="on"></i><i class="live"></i></span><span class="frac">1/2</span></span></div></div>`;
    pnl.append(sheet);
    // the sheet comes from 12px to the right; its title follows 60ms later
    animate(sheet, { opacity: [0, 1], x: [12, 0] }, SPRING.gentle);
    animate($("h3", sheet), { opacity: [0, 1], y: [4, 0] }, { ...enter, delay: 0.06 });
    await wait(1600);
    await animate(sheet, { opacity: 0, x: 8 }, exit).finished; sheet.remove();
    animate(card, { backgroundColor: "var(--surface-raised)" }, { duration: 0.22 });
  }

  const DEMOS = [
    ["memberTurn", "成员的一轮：开始 → 计数 → 结束", memberTurn, "开始：行抬起一层（底色 140ms + 高度 gentle 弹簧），环绕线淡入，步骤行从下方 4px 升起（220ms，晚 80ms）。计数：计时每秒走；token 逐位滚动（detent 弹簧，一次轻微回弹）；换步骤时旧的上移淡出 130ms，新的从下方进来。结束：环绕线跑满一圈（360ms）再淡出，行收回一行，右侧短暂显示这一轮的总数，2 秒后安静。"],
    ["arrive", "新消息到达", arrive, "“正在输入”先退场；作者头像以 pop 弹簧出现，名字和正文晚 40ms 升起，足迹最后淡入。消息从不整体飞入，只有 4px 的位移。"],
    ["stageMove", "任务换阶段", stageMove, "卡片从原位置滑到新阶段（FLIP，snappy 弹簧），两个计数逐位滚动；负责人开工后卡片长出“此刻在做”一行；依赖它的卡片去掉“等 #99”。"],
    ["answer", "回答一个决定", answer, "选中：字母键反色（pop）；主按钮写明“选 A”。发送：其他选项退到 30%，卡片用全系统最慢的一次折叠（560ms，无回弹）收成“已决定”，侧栏的琥珀数字缩小消失。这是唯一刻意放慢的动作：它值得被看见。"],
    ["detail", "详情在侧栏里打开", detail, "点卡片：卡片先换底色（90ms），详情从右侧 12px 处滑入（gentle），标题晚 60ms；返回时 130ms 退出，卡片底色慢慢回落，告诉你刚才看的是哪张。"],
  ];

  Q.section("motion", (el) => {
    el.innerHTML = `<div class="sec-head"><span class="label num"><i>09</i>动效</span><div><h2>动效系统</h2>
      <p>一套规则用在图标、组件和页面上：<b>会动的东西用弹簧，颜色和透明度用曲线</b>；眼睛该先看的先动，跟随的晚 40ms；最多 5 个元素依次出现，每个间隔 30ms；退场是入场时间的 60%；位移最多 4px（详情 12px）。循环动画只有一个：工作中的环绕线。</p></div></div>
      <div class="sub"><h3>节奏与弹簧</h3></div>
      <table class="table3"><thead><tr><th>名字</th><th>数值</th><th>用在</th></tr></thead><tbody>
        <tr><td>instant</td><td>90ms · 曲线</td><td>悬停底色</td></tr>
        <tr><td>fast</td><td>140ms · 曲线</td><td>按下、小的淡入淡出、退场（入场的 60%）</td></tr>
        <tr><td>base</td><td>220ms · enter 曲线</td><td>元素出现：4px 升起 + 淡入</td></tr>
        <tr><td>slow</td><td>360ms</td><td>环绕线合拢、折叠</td></tr>
        <tr><td>deliberate</td><td>560ms · 无回弹</td><td>只给“决定被回答”</td></tr>
        <tr><td>snappy</td><td>刚度 380 · 阻尼 38</td><td>控件、高亮、卡片换位</td></tr>
        <tr><td>follow</td><td>刚度 900 · 阻尼 60</td><td>跟随指针的高亮（侧栏、菜单）</td></tr>
        <tr><td>detent</td><td>刚度 480 · 阻尼 30</td><td>开关、滚动数字：一次轻微回弹</td></tr>
        <tr><td>gentle</td><td>刚度 240 · 阻尼 31</td><td>高度变化、侧栏详情</td></tr>
        <tr><td>pop</td><td>0.36s · 回弹 0.2</td><td>头像出现、字母键、角标</td></tr>
        <tr><td>减少动效</td><td>—</td><td>不位移、不循环、不回弹；颜色和透明度仍然在 90ms 内变化；环绕线停在一段静止的弧</td></tr>
      </tbody></table>
      ${DEMOS.map(([id, t, , note]) => `<div class="sub"><h3>${t}</h3></div><div class="cell" style="padding:28px 24px 24px"><button class="replay" data-demo="${id}">${I("retry", 12)}重放</button><div class="duo" style="grid-template-columns:1fr 1fr"><div data-theme="graphite"><div class="demo" data-host="${id}"></div></div><div data-theme="paper"><div class="demo" data-host="${id}"></div></div></div><p class="note" style="margin-top:14px">${note}</p></div>`).join("")}`;
  }, () => {
    const run = (id) => { const d = DEMOS.find((x) => x[0] === id); $$(`[data-host=${id}]`).forEach((h) => d[2](h)); };
    $$("[data-demo]").forEach((b) => (b.onclick = () => run(b.dataset.demo)));
    // every demo plays once at load (so none is ever empty), and again when it scrolls into view
    DEMOS.forEach(([id]) => run(id));
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { run(e.target.dataset.host); io.unobserve(e.target); } }), { threshold: 0.6 });
    $$(".demo").forEach((h, i) => { if (i % 2 === 0) io.observe(h); });
  });
  Q.demos = Object.fromEntries(DEMOS.map(([id, , fn]) => [id, fn]));
})();
