// 08 · Composer: an interactive prototype (inline @ tokens, @/# menus, attachments, reply context, send).
Q.section("composer", (el) => {
  const rows = [
    ["空闲", "和普通 IM 一样：没有“发给谁”的一行。占位符说明默认规则——不 @ 人就交给 lead；发送键是一块暗的凹面。"],
    ["聚焦", "外沿多一圈细边。快捷键不常驻，只写在发送按钮的提示里（Enter 发送，Shift+Enter 换行）。"],
    ["输入 @", "菜单从光标上方升起（pop 弹簧）；按前缀过滤；高亮块在条目间滑动；忙碌的成员标“忙”。↑↓ 选择，↵ / ⇥ 确认。"],
    ["@ 在正文里", "选中的 @name 直接变成正文里的一枚胶囊（浅底、整体选中、退格一次删掉），不在别处另起一行徽章。被 @ 的人收到并被叫醒；代码块里的 @ 不算。"],
    ["输入 #", "# 是“引用任务”：输入 # 弹出任务菜单（#ID、标题、阶段），发出后渲染成任务胶囊，成员据此知道你说的是哪张卡。只靠键入触发，底栏不放按钮。"],
    ["附件", "点回形针、把文件拖进输入框、或直接粘贴截图。附件排在输入框顶部（回复条下面、正文上面），每个一张小卡：图片带缩略图，文件带类型和大小，悬停出现 ×。拖入时输入框整体换成一块“松开即可附加”的实心提示。发送后文件复制到群目录的 .quattro/attachments/，消息里带上路径，成员按路径读取（支持图片的引擎直接看图）。"],
    ["发送", "按下发送键时只改变底色。发送后箭头回位，消息气泡升到对话里。"],
    ["回复上下文", "从“待你决定”点回复：回复条以 gentle 弹簧展开（它就说明了发给谁，不需要再 @）；发出后气泡带一行引用，决策卡原位显示“已答复”。"],
    ["发送失败", "外沿变红，文字和附件保留；发送键变成重试图标，旁边一行“没有送达，点这里重试”。"],
    ["接力上限", "输入框上方出现一行浅琥珀提示：“成员之间的自动接力已暂停，发一条消息就能继续”。"],
  ];
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>08</i>输入</span><div><h2>Composer</h2>
      <p>几乎所有事都从这里开始。它回答一个问题：<b>这条消息会叫醒谁？</b>像普通 IM 一样：@ 谁就写在正文里，变成一枚胶囊；不 @ 任何人时交给 lead；回复某人时，输入框顶上的回复条说明了发给谁。下面是可交互的原型——试试输入 @ 和 #。</p></div></div>
    <div class="grid g2" style="align-items:start">
      <div class="board-spec" style="padding:18px">
        <div class="chat" id="demoChat" style="min-height:170px;justify-content:flex-end;padding:0"></div>
        <div id="demoNotice"></div>
        <div class="typing-slot" id="demoTyping"></div>
        <div class="composer" id="demoComposer">
          <div class="reply-ctx-wrap" id="demoReplyWrap"></div>
          <div class="attachments" id="demoFiles"></div>
          <div class="composer-edit"><div class="composer-mirror" id="demoMirror" aria-hidden="true"></div><textarea class="composer-textarea" id="demoInput" rows="2" placeholder="说你要什么。不 @ 人就交给 lead。"></textarea></div>
          <div class="drop-hint">${QIcons.icon("attach", { size: "control" })}松开即可附加</div>
          <div class="composer-foot">
            <button class="icon-btn" title="附件（也可以拖入或粘贴）" id="btnAttach"><span data-i="attach" data-size="control"></span></button>
            <button class="icon-btn" title="提到成员 (@)" id="btnAt"><span data-i="at" data-size="control"></span></button>
            <span class="grow"></span>
            <span class="err-msg" id="demoErr"></span>
            <button class="send" id="demoSend" title="发送 · Enter（Shift+Enter 换行）"><span data-i="send" data-size="control"></span></button>
          </div>
          <div id="demoMenu" style="position:absolute;left:8px;bottom:calc(100% + 8px);z-index:5"></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <button class="btn btn--sm" id="demoReplyBtn"><span data-i="reply" data-size="inline"></span>从“待你决定”回复 lead</button>
          <button class="btn btn--sm btn--ghost" id="demoFail">模拟发送失败</button>
          <button class="btn btn--sm btn--ghost" id="demoPause">模拟接力达到上限</button>
        </div>
      </div>
      <table class="spec-table"><thead><tr><th style="width:96px">状态</th><th>表现</th></tr></thead>
        <tbody>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("")}</tbody></table>
    </div>`;
}, () => {
  const { $, $$, I, M, SPRING, animate, tile, track, wait } = Q;
  const TEAM = [{ ...M.lead, desc: "负责人 · 分派与合并" }, { ...M.fe, desc: "前端 · React 与界面", busy: true }, { ...M.be, desc: "后端 · Rust 服务", busy: true }, { ...M.be2, desc: "数据库 · 迁移" }, { ...M.rv, desc: "代码评审" }];
  const TASKS = [{ id: 12, title: "登录页 500 报错修复", stage: 1 }, { id: 13, title: "设置页重做", stage: 1 }, { id: 14, title: "数据库迁移脚本", stage: 1 }, { id: 15, title: "发布流程脚本", stage: 0 }];
  const input = $("#demoInput"), menuEl = $("#demoMenu"), comp = $("#demoComposer"), sendBtn = $("#demoSend"), mirror = $("#demoMirror"), replyWrap = $("#demoReplyWrap");
  let shown = [], menu = null, replyCtx = null, failed = false;
  const known = (n) => TEAM.some((t) => t.name === n) || n === "all";
  const stripCode = (t) => t.replace(/```[\s\S]*?```|`[^`\n]*`/g, " ");
  const mentions = (t) => [...new Set([...stripCode(t).matchAll(/(^|[^\w])@([a-z][\w-]*)/g)].map((m) => m[2]))].filter(known);
  const esc = (t) => t.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);

  const renderMirror = () => (mirror.innerHTML = esc(input.value).replace(/(^|[^\w])@([a-z][\w-]*)/g, (m, p, n) => (known(n) ? `${p}<span class="tok-at">@${n}</span>` : m)).replace(/(^|[^\w])#(\d+)/g, (m, p, id) => (TASKS.some((t) => t.id === +id) ? `${p}<span class="tok-task">#${id}</span>` : m)) + (input.value.endsWith("\n") ? " " : ""));
  // Who this message wakes: @ in the text (outside code), the member being replied to, or the lead.
  function renderRecipients() {
    let next = mentions(input.value);
    if (next.includes("all")) next = TEAM.map((t) => t.name);
    if (replyCtx && !next.includes(replyCtx.member)) next = [replyCtx.member, ...next];
    shown = next;
  }
  function setReply(ctx) {
    replyCtx = ctx;
    if (ctx) {
      replyWrap.innerHTML = `<div class="reply-ctx"><span class="grow">回复 <b>${ctx.member}</b> · #${ctx.task.id} ${ctx.task.title}<span class="q">${ctx.quote}</span></span><button class="icon-btn icon-btn--sm">${I("close", "inline")}</button></div>`;
      $(".icon-btn", replyWrap).onclick = () => { setReply(null); update(); };
      animate(replyWrap, { height: [0, $(".reply-ctx", replyWrap).offsetHeight + 8] }, SPRING.gentle);
    } else if (replyWrap.offsetHeight) animate(replyWrap, { height: 0 }, SPRING.gentle);
  }
  function tokenBefore() {
    const m = /(^|[^\w])([@#])([\w-]*)$/.exec(input.value.slice(0, input.selectionStart));
    return m ? { kind: m[2], q: m[3].toLowerCase(), start: input.selectionStart - m[3].length } : null;
  }
  function renderMenu() {
    const tok = tokenBefore();
    if (!tok) return closeMenu();
    const items = tok.kind === "@" ? [...TEAM, { name: "all", desc: "全体成员（很少需要）" }].filter((m) => m.name.startsWith(tok.q)) : TASKS.filter((t) => String(t.id).startsWith(tok.q) || t.title.includes(tok.q));
    if (!items.length) return closeMenu();
    const fresh = !menu || menu.kind !== tok.kind;
    menu = { ...tok, items, sel: fresh ? 0 : Math.min(menu.sel, items.length - 1) };
    const hl = (n) => (tok.q ? `<em>${n.slice(0, tok.q.length)}</em>${n.slice(tok.q.length)}` : n);
    menuEl.innerHTML = `<div class="menu"><div class="menu-label label">${tok.kind === "@" ? "提到成员 · 会叫醒对方" : "引用任务"}</div><div class="menu-list"><div class="menu-hl"></div>${items.map((it, i) => tok.kind === "@"
      ? `<div class="menu-item" data-idx="${i}">${it.id ? tile(it, "av--sm") : `<span class="av av--sm">${I("team", "inline")}</span>`}<div><div class="nm">${hl(it.name)}</div><div class="desc">${it.desc}</div></div><span class="right">${it.busy ? "忙" : ""}</span></div>`
      : `<div class="menu-item" data-idx="${i}"><span class="mono t3" style="width:28px">#${it.id}</span><div><div class="nm">${it.title}</div></div><span style="width:40px">${track(it.stage, { bare: true })}</span></div>`).join("")}</div><div class="menu-foot"><span><span class="kbd">↑↓</span> 选择</span><span><span class="kbd">↵</span> 确认</span><span><span class="kbd">Esc</span> 关闭</span></div></div>`;
    if (fresh) animate($(".menu", menuEl), { opacity: [0, 1], y: [6, 0], scale: [0.98, 1] }, SPRING.pop);
    $$(".menu-item", menuEl).forEach((it) => { it.onmousedown = (e) => { e.preventDefault(); pick(+it.dataset.idx); }; it.onmouseenter = () => { menu.sel = +it.dataset.idx; moveHl(true); }; });
    moveHl(false);
  }
  function moveHl(spring) {
    const it = $$(".menu-item", menuEl)[menu.sel], hl = $(".menu-hl", menuEl);
    if (!it || !hl) return;
    hl.style.height = it.offsetHeight + "px";
    animate(hl, { y: it.offsetTop }, spring ? SPRING.follow : { duration: 0 });
  }
  function closeMenu() { const m = $(".menu", menuEl); if (m) animate(m, { opacity: 0, y: 4 }, { duration: 0.12 }).then(() => (menuEl.innerHTML = "")); menu = null; }
  function pick(i) {
    const it = menu.items[i], word = menu.kind === "@" ? it.name : String(it.id);
    const before = input.value.slice(0, menu.start), after = input.value.slice(input.selectionStart);
    input.value = before + word + " " + after;
    const pos = before.length + word.length + 1;
    input.setSelectionRange(pos, pos); input.focus(); menu = null; menuEl.innerHTML = ""; update();
  }
  function clearFail() { if (!failed) return; failed = false; comp.classList.remove("error"); sendBtn.classList.remove("retry"); sendBtn.innerHTML = I("send", "control"); $("#demoErr").textContent = ""; }
  function update() {
    const has = input.value.trim().length > 0;
    if (!failed) sendBtn.classList.toggle("ready", has);
    renderMirror(); renderRecipients(); renderMenu();
  }
  const fmt = (t) => esc(t).replace(/(^|[^\w])@([a-z][\w-]*)/g, '$1<span class="mention">@$2</span>').replace(/(^|[^\w])#(\d+)/g, (m, p, id) => { const k = TASKS.find((x) => x.id === +id); return k ? `${p}<span class="taskref">${track(k.stage, { bare: true })}#${k.id} ${k.title}</span>` : m; });

  // attachments: the paperclip adds sample files; real drops and pastes work too
  const files = [];
  const SAMPLES = [{ name: "登录报错截图.png", size: 182000, image: true }, { name: "需求说明.pdf", size: 1240000 }, { name: "server.log", size: 48200 }];
  const kb = (n) => (n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB");
  const fileChip = (f, i) => `<span class="att" data-i="${i}">${f.image ? `<span class="att-thumb">${I("image", "inline")}</span>` : `<span class="att-thumb">${I("file", "inline")}</span>`}<span class="att-name">${f.name}</span><span class="att-size">${kb(f.size)}</span><button class="att-x" title="移除">${I("close", "inline")}</button></span>`;
  const renderFiles = (popLast) => {
    $("#demoFiles").innerHTML = files.map(fileChip).join("");
    $$(".att-x", $("#demoFiles")).forEach((x) => (x.onmousedown = (e) => { e.preventDefault(); const c = x.closest(".att"); animate(c, { opacity: 0, scale: 0.85 }, { duration: 0.12 }).then(() => { files.splice(+c.dataset.i, 1); renderFiles(); }); }));
    if (popLast) animate($("#demoFiles .att:last-child"), { opacity: [0, 1], scale: [0.8, 1] }, SPRING.pop);
  };
  const addFile = (f) => { files.push(f); renderFiles(true); };
  $("#btnAttach").onclick = () => addFile(SAMPLES[files.length % SAMPLES.length]);
  const fromList = (list) => [...list].forEach((f) => addFile({ name: f.name || "粘贴的图片.png", size: f.size, image: f.type.startsWith("image/") }));
  comp.addEventListener("dragover", (e) => { e.preventDefault(); comp.classList.add("drop"); });
  comp.addEventListener("dragleave", (e) => { if (!comp.contains(e.relatedTarget)) comp.classList.remove("drop"); });
  comp.addEventListener("drop", (e) => { e.preventDefault(); comp.classList.remove("drop"); fromList(e.dataTransfer.files); });
  input.addEventListener("paste", (e) => { if (e.clipboardData.files.length) { e.preventDefault(); fromList(e.clipboardData.files); } });
  async function send() {
    const text = input.value.trim();
    if (!text && !files.length) return;
    clearFail();
    const to = shown.length ? shown : ["lead"];
    const arrow = $(".mv", sendBtn);
    if (arrow) animate(arrow, { y: [0, -16], opacity: [1, 0] }, { duration: 0.16, ease: "easeIn" }).then(() => animate(arrow, { y: [12, 0], opacity: [0, 1] }, SPRING.pop));
    const chat = $("#demoChat"), from = input.getBoundingClientRect();
    const quote = replyCtx ? `<div class="bubble-quote">${I("reply", "inline")}${replyCtx.member} · #${replyCtx.task.id} ${replyCtx.task.title}</div>` : "";
    chat.insertAdjacentHTML("beforeend", `<div class="msg msg--boss" style="padding:6px 0"><div class="bubble">${quote}${fmt(text)}${files.length ? `<div class="bubble-files">${files.map((f, i) => fileChip(f, i)).join("")}</div>` : ""}</div></div>`);
    const bubble = $(".bubble", chat.lastElementChild), r = bubble.getBoundingClientRect();
    animate(bubble, { x: [from.left - r.left, 0], y: [from.top - r.top, 0], opacity: [0, 1], scale: [0.96, 1] }, SPRING.gentle);
    $$(".msg--boss", chat).slice(0, -2).forEach((l) => l.remove());
    $("#demoNotice").innerHTML = "";
    input.value = ""; files.length = 0; renderFiles(); setReply(null); update();
    await wait(400);
    $("#demoTyping").innerHTML = Q.typing(to.filter((n) => n !== "all"));
    animate($("#demoTyping .typing"), { opacity: [0, 1] }, { duration: 0.1 });
  }
  input.addEventListener("input", () => { clearFail(); update(); });
  input.addEventListener("click", update);
  input.addEventListener("focus", () => comp.classList.add("focus"));
  input.addEventListener("blur", () => { comp.classList.remove("focus"); setTimeout(closeMenu, 120); });
  input.addEventListener("keydown", (e) => {
    if (menu) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); menu.sel = (menu.sel + (e.key === "ArrowDown" ? 1 : -1) + menu.items.length) % menu.items.length; moveHl(true); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(menu.sel); return; }
      if (e.key === "Escape") { closeMenu(); return; }
    }
    if (e.key === "Backspace" && input.selectionStart === input.selectionEnd) {
      const before = input.value.slice(0, input.selectionStart), m = /(^|[^\w])@([a-z][\w-]*) ?$/.exec(before);
      if (m && known(m[2])) { e.preventDefault(); input.setRangeText("", before.length - m[0].length + m[1].length, input.selectionStart, "end"); update(); return; }
    }
    if (e.key === "Escape" && replyCtx) { setReply(null); update(); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  sendBtn.onclick = send;
  const insertTok = (ch) => { input.focus(); input.setRangeText((input.value && !/\s$/.test(input.value) ? " " : "") + ch, input.selectionStart, input.selectionEnd, "end"); update(); };
  $("#btnAt").onclick = () => insertTok("@");
  $("#demoReplyBtn").onclick = () => { setReply({ member: "lead", task: TASKS[2], quote: "users_v1 保留一个版本，还是直接删？" }); input.focus(); update(); };
  $("#demoFail").onclick = () => {
    if (!input.value.trim()) input.value = "@be2 #14 先保留 users_v1 一个版本，下个迭代再清理";
    failed = true; comp.classList.add("error"); sendBtn.classList.remove("ready"); sendBtn.classList.add("retry");
    sendBtn.innerHTML = I("retry", "row"); $("#demoErr").textContent = "没有送达，点这里重试";
    animate(comp, { x: [0, -4, 4, -2, 0] }, { duration: 0.34 }); update();
  };
  $("#demoPause").onclick = () => { $("#demoNotice").innerHTML = `<div class="composer-notice">成员之间的自动接力已暂停（30 次）。发一条消息就能继续。</div>`; animate($("#demoNotice .composer-notice"), { opacity: [0, 1], y: [6, 0] }, SPRING.pop); };
  update();
});
