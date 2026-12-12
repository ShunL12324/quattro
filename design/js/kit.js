// v3 component kit: renders the six core components and the app frame from plain data,
// so the component sheet, the motion demos and the final pages share one implementation.
(() => {
  const { I, animate, SPRING, $, $$ } = Q;

  // ------------------------------------------------------------------ the team (real forms)
  const T = {
    lead: { id: 1, name: "lead", role: "负责人", form: "director", lead: true },
    mira: { id: 27, name: "mira", role: "桌面端前端与 Tauri 外壳", form: "hedgehog" },
    kai: { id: 31, name: "kai", role: "后台调度与引擎", form: "poodle" },
    otto: { id: 38, name: "otto", role: "平台集成与进程", form: "frog" },
    iris: { id: 43, name: "iris", role: "视觉设计：图标、动效、细节", form: "lamb" },
    vic: { id: 45, name: "vic", role: "本机工具与系统健康", form: "seal" },
  };

  // ------------------------------------------------------------------ formatting
  /** 812 · 9.4k · 41.2k · 1.31M: three significant figures at most. */
  const tok = (n) => (n < 1000 ? String(n) : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : n < 1e5 ? 1 : 0)}k` : `${(n / 1e6).toFixed(2)}M`);
  /** A duration, never a time of day: figures carry the weight, units step back.
   *  Running: 42 秒 · 12 分 41 秒 · 1 时 02 分. Finished (live = false): 42 秒 · 12 分 · 1 时 02 分. */
  const clock = (s, live = true) => {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60, u = (t) => `<small>${t}</small>`;
    if (h) return `${h}${u("时")}${String(m).padStart(2, "0")}${u("分")}`;
    if (m) return live ? `${m}${u("分")}${String(x).padStart(2, "0")}${u("秒")}` : `${m}${u("分")}`;
    return `${x}${u("秒")}`;
  };
  const mx = (v, unit, cls = "") => `<span class="mx ${cls}"><b>${v}</b>${unit}</span>`;

  // ------------------------------------------------------------------ portrait + arc
  /** The working mark: a short segment that orbits the portrait's own rounded square. */
  const ARC = (s, gap = 3.5) => { const w = s + gap * 2, r = s * 0.32 + gap; return `<svg class="arc" viewBox="-1 -1 ${w + 2} ${w + 2}" style="inset:${-gap - 1}px;width:${w + 2}px;height:${w + 2}px"><rect x="0" y="0" width="${w}" height="${w}" rx="${r}" pathLength="100"/></svg>`; };
  const pv = (m, size = 32, state = "") => {
    const { form } = m.form ? m : QAvatars.assign(m.id ?? m.name, { lead: m.lead });
    return `<span class="pv pv--${size} ${state === "live" ? "is-live" : state === "ask" ? "is-asking" : ""}" title="${m.name}">${ARC(size, size <= 24 ? 2.5 : 3.5)}<span class="av">${QAvatars.svg(form)}</span></span>`;
  };

  // ------------------------------------------------------------------ steps
  const KIND = { cmd: ["terminal", "运行"], edit: ["edit", "编辑"], read: ["search", "读取"], say: ["send", "发消息"], text: ["chat", "思考"], web: ["link", "查资料"], error: ["warning", "失败"] };
  /** A long command keeps its head and its target: "cargo test … wake", never "cargo test -…". */
  const shortCmd = (c) => { const w = c.split(/\s+/); return c.length <= 18 || w.length < 4 ? c : `${w.slice(0, 2).join(" ")} … ${w.at(-1)}`; };
  /** A step as verb + object. Commands keep their monospaced face; the full text is the tooltip. */
  const step = (kind, obj, { failed = false, code = kind === "cmd" } = {}) => {
    const [ic, verb] = KIND[kind] || KIND.text;
    return `<span class="step ${failed ? "is-failed" : ""}" title="${verb} ${obj}">${I(ic, 12)}<span class="v">${verb}</span><span class="o ${code ? "code" : ""}">${code ? shortCmd(obj) : obj}</span></span>`;
  };

  // ------------------------------------------------------------------ member row
  /**
   * state: idle | live | ask | err | paused. r = the running (or last) turn:
   * { secs, steps, tokens, kind, obj, files, last, recent: [[kind, obj, "12:40"], …] }
   */
  function memberRow(m, state = "idle", r = {}, { open = false } = {}) {
    const role = `<span class="role">${m.role}</span>`;
    if (state === "live") {
      const head = `<span class="who"><span class="nm">${m.name}</span>${role}</span>`;
      const end = `<span class="end"><span class="clock" data-clock="${r.secs || 0}">${clock(r.secs || 0)}</span><span class="chev">${I("chevron-down", 14)}</span></span>`;
      const fig = r.tokens === null ? mx(`${Math.round((r.ctx.used / r.ctx.size) * 100)}%`, "上下文") : mx(`<span data-roll="tokens">${tok(r.tokens)}</span>`, "", "mx--tok");
      const line2 = `<span class="line2">${step(r.kind, r.obj)}<span class="mxs" title="这一轮：${r.steps} 步 · ${r.tokens === null ? "" : tok(r.tokens) + " token"}">${mx(`<span data-roll="steps">${r.steps}</span>`, "步")}${fig}</span></span>`;
      const row = `<div class="mrow mrow--work ${open ? "is-open" : ""}" data-member="${m.name}">${pv(m, 32, "live")}${head}${end}${line2}</div>`;
      return open ? `<div class="mcard">${row}${runDetail(r)}</div>` : row;
    }
    const right = {
      idle: r.last ? `<span class="hint">今天 ${tok(r.today ?? r.tokens)} token · 上次 ${r.last}</span>` : "",
      ask: `<span class="state state--ask">${I("at", 12)}等你决定</span>`,
      err: `<span class="state state--err">${I("warning", 12)}这一轮失败</span><span class="hint">重试</span>`,
      paused: `<span class="state state--paused">${I("pause", 12)}已暂停</span>`,
    }[state] || "";
    return `<div class="mrow" data-member="${m.name}">${pv(m, 28, state === "ask" ? "ask" : "")}<span class="who"><span class="nm">${m.name}</span>${role}</span><span class="end">${right}</span></div>`;
  }
  /** The unfolded turn under a working row: time, steps, tokens (split as the engine reports
   *  them), how full the context is, the files changed and the last steps. */
  function runDetail(r) {
    const files = r.files || [];
    const t = r.tok || { input: r.tin || 0, cache_read: 0, cache_write: 0, output: r.tout || 0 };
    const total = r.tokens ?? (t.input + t.cache_read + t.cache_write + t.output);
    const ctx = r.ctx ? `<span class="fact"><span class="k">上下文</span><span class="v">${tok(r.ctx.used)}${r.ctx.size ? `<small>/ ${tok(r.ctx.size)}</small>` : ""}</span>${r.ctx.size ? `<span class="meter"><i style="width:${Math.round((r.ctx.used / r.ctx.size) * 100)}%"></i></span>` : ""}</span>` : "";
    return `<div class="mrun">
      <div class="facts">
        <span class="fact"><span class="k">已运行</span><span class="v" data-clock="${r.secs}">${clock(r.secs)}</span></span>
        <span class="fact"><span class="k">步数</span><span class="v">${r.steps}</span></span>
        ${r.tokens === null ? "" : `<span class="fact"><span class="k">token</span><span class="v">${tok(total)}</span></span>`}
        ${ctx}
      </div>
      ${r.tokens === null ? `<div class="split">这个引擎不报告 token，只报告上下文用量</div>` : `<div class="split" title="新输入 ${tok(t.input)} · 缓存读 ${tok(t.cache_read)} · 缓存写 ${tok(t.cache_write)} · 输出 ${tok(t.output)}">输入 <b>${tok(t.input)}</b> · 输出 <b>${tok(t.output)}</b> · 缓存 <b>${tok(t.cache_read + t.cache_write)}</b></div>`}
      ${files.length ? `<div class="files">${files.slice(0, 2).map((f) => `<span class="fchip">${I("file", 12)}${f}</span>`).join("")}${files.length > 2 ? `<span class="fchip fchip--more">+${files.length - 2}</span>` : ""}</div>` : ""}
      <ol class="steps">${(r.recent || []).map(([k, o, t]) => `<li>${step(k, o)}<span class="t">${t}</span></li>`).join("")}</ol>
      <button class="more">完整记录 ${I("chevron-right", 12)}</button>
    </div>`;
  }

  // ------------------------------------------------------------------ task card
  const STAGE_IC = { todo: "stage-queued", doing: "stage-active", done: "stage-done", blocked: "stage-blocked" };
  /**
   * t: { id, title, owners: [names], stage, live: {kind,obj,secs}, subs: [{id,title,owner,done,live}],
   *      flags: ["needs"|"blocked"], wait: 93, age: "2 小时" }
   */
  function taskCard(t) {
    const owners = (t.owners || []).map((n) => pv(T[n], 20, t.liveOwner === n ? "live" : "")).join("");
    const ownerName = t.owners?.length === 1 ? `<span class="ell">${t.owners[0]}</span>` : "";
    const flags = (t.flags || []).map((f) => f === "needs" ? `<span class="flag flag--needs">${I("at", 12)}待你决定</span>` : f === "blocked" ? `<span class="flag flag--blocked">${I("stage-blocked", 12)}受阻</span>` : "").join("") + (t.wait ? `<span class="flag flag--wait">${I("clock", 12)}等 #${t.wait}</span>` : "");
    const done = (t.subs || []).filter((s) => s.done).length;
    const progress = t.subs?.length ? `<span class="segs">${t.subs.map((s) => `<i class="${s.done ? "on" : s.live ? "live" : ""}"></i>`).join("")}</span><span class="frac">${done}/${t.subs.length}</span>` : "";
    if (t.stage === "done") return `<div class="tcard is-done" data-card="${t.id}"><div class="meta"><span class="i-done" style="color:var(--ok);display:grid">${I("stage-done", 14)}</span><span class="ttl ell" style="flex:1">${t.title}</span><span class="age">${t.age}</span><span class="id">#${t.id}</span></div></div>`;
    const live = t.live ? `<div class="live">${step(t.live.kind, t.live.obj)}</div>` : "";
    const subs = t.subs?.length ? `<div class="stks">${t.subs.map((s) => `<div class="stk ${s.done ? "is-done" : ""}">${I(s.done ? "stage-done" : s.live ? "stage-active" : "stage-queued", 14)}<span class="sid">#${s.id}</span><span class="ell">${s.title}</span>${pv(T[s.owner], 20, s.live ? "live" : "")}</div>`).join("")}</div>` : "";
    return `<div class="tcard ${(t.flags || []).includes("needs") ? "is-needs" : ""}" data-card="${t.id}"><div class="ttl">${t.title}</div>${live}
      <div class="meta"><span class="owner"><span class="owners">${owners}</span>${ownerName}</span>${flags}<span class="grow"></span>${progress}${t.age ? `<span class="age">${t.age}</span>` : ""}<span class="id">#${t.id}</span></div>${subs}</div>`;
  }

  // ------------------------------------------------------------------ group row
  const ARC_SM = ARC(22, 3);
  /** g: { name, mark, on, unread, at, needs, live } */
  const groupRow = (g) => `<div class="grow-row ${g.on ? "on" : ""} ${g.unread && !g.on ? "unread" : ""} ${g.live ? "is-live" : ""}"><span class="gm">${ARC_SM}${g.mark}</span><span class="nm">${g.name}</span><span class="end">${g.needs ? `<span class="pill pill--needs" title="${g.needs} 件待你决定">${g.needs}</span>` : ""}${g.at && !g.on ? `<span class="pill pill--at">@</span>` : ""}${g.unread && !g.on && !g.needs ? `<span class="pill">${g.unread > 99 ? "99+" : g.unread}</span>` : ""}</span></div>`;

  // ------------------------------------------------------------------ messages
  const cref = (id, title, ic = "stage-active") => `<span class="cref">${I(ic, 12)}<span class="cid">#${id}</span><span class="ct">${title}</span></span>`;
  const mention = (n, me = false) => `<span class="mention ${me ? "mention--me" : ""}">@${n}</span>`;
  /** The footprint of the turn that ended with this message. */
  const foot = (r, open = false) => `<div class="foot ${open ? "is-open" : ""}">${I("terminal", 12)}<span class="mxs">${mx(r.steps, "步")}${mx(tok(r.tokens), "token")}${r.files ? mx(r.files, "个文件") : ""}${mx(clock(r.secs, false), "")}</span><span class="chev">${I("chevron-right", 12)}</span></div>${open ? `<div class="foot-steps"><ol class="steps">${r.recent.map(([k, o, t]) => `<li>${step(k, o)}<span class="t">${t}</span></li>`).join("")}</ol></div>` : ""}`;
  const msg = (who, html, { time = "", same = false, run = null, runOpen = false } = {}) =>
    `<div class="m ${same ? "same" : ""}">${pv(T[who] || who, 32)}<div class="mb"><div class="head"><span class="nm">${who}</span><span class="tm">${time}</span></div><div class="body">${html}</div>${run ? foot(run, runOpen) : ""}</div></div>`;
  const boss = (html, readers = []) => `<div class="m m--boss"><div class="bubble">${html}</div>${readers.length ? `<div class="rd"><span class="stack">${readers.map((n) => pv(T[n], 16)).join("")}</span>已读</div>` : ""}</div>`;
  const sys = (icon, html) => `<div class="sys">${I(icon, 12)}<span>${html}</span></div>`;

  // ------------------------------------------------------------------ decision card
  /** a: { from, time, q, opts: [[key, text, rec]], picked, done } */
  function ask(a) {
    if (a.done) return `<div class="ask is-done"><div class="ask-done">${I("check", 14)}你选了 <b>${a.done}${a.doneText ? `：${a.doneText}` : ""}</b><span class="t4" style="margin-left:6px">${a.doneAt || ""}</span></div></div>`;
    return `<div class="ask"><div class="ask-head"><span class="flag flag--needs">${I("at", 12)}待你决定</span><span>${a.from} · ${a.time}</span></div>
      <div class="q">${a.q}</div>
      <div class="opts">${a.opts.map(([k, txt, rec]) => `<button class="opt ${a.picked === k ? "is-picked" : ""}" data-opt="${k}"><span class="key">${k}</span><span>${txt}</span>${rec ? `<span class="rec">建议</span>` : "<span></span>"}</button>`).join("")}</div>
      <div class="acts">${a.picked ? `<button class="btn btn--sm btn--primary">${I("send", 14)}选 ${a.picked}</button>` : ""}<button class="btn btn--sm btn--ghost">${I("reply", 14)}补充说明</button></div></div>`;
  }

  // ------------------------------------------------------------------ composer
  /** c: { state: empty|typing|mention|attach|sending|offline, text, to: [names] } */
  function composer(c = {}) {
    const to = c.to?.length ? c.to : ["lead"];
    const toLine = `<div class="to">${I("arrow-right", 12)}发给 ${to.map((n) => `${pv(T[n], 16)}<b>${n}</b>`).join("、")}</div>`;
    const text = c.text ? `${c.text}<span class="caret"></span>` : `<span class="ph">说你要什么…</span>`;
    const atts = c.atts ? `<div class="atts">${c.atts.map((a) => `<div class="att ${a.err ? "is-err" : ""}"><span class="th">${a.img ? `<span class="img" style="background:${a.img}"></span>` : I("file", 14)}</span><span><div class="an">${a.name}</div><div class="as">${a.err ? "上传失败 · 重试" : a.p != null && a.p < 1 ? `${Math.round(a.p * 100)}%` : a.size}</div></span>${a.p != null && a.p < 1 ? `<svg class="ring" viewBox="0 0 14 14"><circle class="bg" cx="7" cy="7" r="5.5"/><circle class="fg" cx="7" cy="7" r="5.5" stroke-dasharray="${34.6 * a.p} 40"/></svg>` : `<span class="x">${I("close", 12)}</span>`}</div>`).join("")}</div>` : "";
    const ready = c.text || c.atts;
    const pick = c.state === "mention" ? `<div class="pick"><div class="lbl">提到成员 · 会叫醒对方</div>${c.pick.map(([n, on, st], i) => `<div class="it ${i === 0 ? "on" : ""}">${pv(T[n], 28, st === "live" ? "live" : "")}<span style="min-width:0"><div class="nm">${on ? `<em>${n.slice(0, on)}</em>${n.slice(on)}` : n}</div><div class="rl">${T[n].role}</div></span><span class="st">${st === "live" ? "工作中" : ""}</span></div>`).join("")}<div class="foot2"><span><span class="kbd">↑↓</span> 选择</span><span><span class="kbd">↵</span> 确认</span><span><span class="kbd">esc</span> 关闭</span></div></div>` : "";
    return `<div class="cmp-wrap"><div class="cmp ${c.state && c.state !== "empty" ? "is-focus" : ""}">${pick}${c.state === "empty" ? "" : toLine}${atts}<div class="field">${text}</div>
      <div class="bar"><button class="icon-btn" title="附件">${I("attach", 18)}</button><button class="icon-btn" title="提到成员">${I("at", 18)}</button><button class="send2 ${ready ? "ready" : ""} ${c.state === "sending" ? "busy" : ""}">${I(c.state === "sending" ? "clock" : "send", 18)}</button></div></div></div>`;
  }

  // ------------------------------------------------------------------ rolling figures
  /** Replaces el's text with `to`, each changed digit springing in from below. */
  function roll(el, to) {
    const from = el.textContent; to = String(to);
    if (from === to) return;
    el.innerHTML = [...to].map((ch, i) => /\d/.test(ch) ? `<span class="roll"><span class="d" data-to="${ch}" data-from="${/\d/.test(from[i] || "") ? from[i] : ch}">${[...Array(10).keys()].map((k) => `<span>${k}</span>`).join("")}</span></span>` : `<span class="c">${ch}</span>`).join("");
    $$(".d", el).forEach((d) => {
      const a = +d.dataset.from, b = +d.dataset.to;
      d.style.transform = `translateY(${-a}lh)`;
      if (a !== b) animate(d, { transform: [`translateY(${-a}lh)`, `translateY(${-b}lh)`] }, SPRING.detent);
      else d.style.transform = `translateY(${-b}lh)`;
    });
    setTimeout(() => { if (el.isConnected) el.textContent = to; }, 900);
  }
  /** Ticks every [data-clock] inside root once a second. */
  function tickClocks(root = document) {
    setInterval(() => $$("[data-clock]", root).forEach((el) => { const s = +el.dataset.clock + 1; el.dataset.clock = s; el.innerHTML = clock(s); }), 1000);
  }

  // ------------------------------------------------------------------ app frame
  const GROUPS = [
    { name: "Shun", mark: "SH", unread: 0, needs: 1 },
    { name: "quattro", mark: "QU", live: true },
    { name: "comfyui-test", mark: "CT", unread: 83, at: true },
    { name: "figurine", mark: "FI", unread: 12, live: true },
    { name: "douyin-download", mark: "DD", unread: 27 },
    { name: "iphone-hands", mark: "IH", unread: 6, at: true },
  ];
  const REMOTE = [{ name: "comfy-portal", mark: "CP", unread: 31 }];
  const rail = (active = "quattro", groups = GROUPS) => `<aside class="rail3"><div class="search">${I("search", 16)}<span class="grow">搜索</span><span class="kbd">Ctrl</span><span class="kbd">K</span></div>
    <div class="rh"><span>群</span><button class="icon-btn icon-btn--sm">${I("plus", 14)}</button></div>
    <div class="list">${groups.map((g) => groupRow({ ...g, on: g.name === active })).join("")}</div>
    ${groups.length ? `<div class="rail-host">${I("link", 12)}Shun’s MacBook Pro</div><div class="list">${REMOTE.map(groupRow).join("")}</div>` : ""}
    <div class="rf">${I("dial", 16)}设置</div></aside>`;
  const tbar = () => `<div class="tbar"><div class="brand">${QLogo.mark({ size: 18 })}${QWordmark.wordmark({ height: 9 })}</div><div class="win-btns"><button>${I("win-min", 16)}</button><button>${I("win-max", 16)}</button><button class="close">${I("win-close", 16)}</button></div></div>`;
  const ghead = (g = { name: "quattro", mark: "QU", path: "~/orca/projects/quattro" }, waiting = 0) => `<div class="ghead"><span class="gm">${g.mark}</span><h2>${g.name}</h2><span class="path">${g.path || ""}</span><span class="r">${waiting ? `<span class="waiting">${I("at", 12)}${waiting} 件待你决定</span>` : ""}<button class="icon-btn" title="侧栏">${I("panel", 16)}</button></span></div>`;
  const TABS = [["tasks", "任务"], ["branch", "改动"], ["folder", "文件"], ["library", "资料"], ["dial", "群设置"]];
  const tabs = (on = 0) => `<div class="pnl-tabs"><div class="seg seg--fill" data-seg><span class="thumb"></span>${TABS.map(([ic, t], i) => `<button class="${i === on ? "on" : ""}">${I(ic, 14)}${t}</button>`).join("")}</div></div>`;
  /** A whole window: { theme, active, main (html), panel (html|null), dialog (html) } */
  const app = (o) => `<div class="app" data-theme="${o.theme || "graphite"}">${tbar()}<div class="body3">${rail(o.active ?? "quattro", o.groups)}<div class="sheet3 ${o.panel ? "" : "no-panel"}">${o.main}${o.panel || ""}</div></div>${o.dialog || ""}</div>`;
  /** Scales every .app inside .app-fit to its column. */
  function fitApps() {
    $$(".app-fit").forEach((f) => { const a = $(".app", f); if (!a) return; const s = Math.min(1, f.clientWidth / 1440); a.style.transform = `scale(${s})`; f.style.height = 900 * s + "px"; });
  }

  /** "be2、lead 正在输入": the portraits play their typing loop (js/lib/avatars.js watches .typing-avs). */
  Q.typing = (names) => `<div class="typing2"><span class="typing-avs" style="display:inline-flex;gap:2px">${[].concat(names).map((n) => `<span class="av" style="--s:18px;width:18px;height:18px">${QAvatars.svg(QAvatars.assign(n).form)}</span>`).join("")}</span><span class="dots"><i></i><i></i><i></i></span><b style="color:var(--text-2);font-weight:500">${[].concat(names).join("、")}</b> 正在输入</div>`;

  Q.K = { T, tok, clock, mx, pv, step, memberRow, runDetail, taskCard, groupRow, cref, mention, msg, boss, sys, foot, ask, composer, roll, tickClocks, rail, tbar, ghead, tabs, app, fitApps, GROUPS };
})();
