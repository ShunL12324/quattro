/* Static examples share a single set of renderers, offline, with no daemon. */
window.Q = (() => {
  const $ = (s, root = document) => root.querySelector(s);
  const all = (s, root = document) => [...root.querySelectorAll(s)];
  const esc = (s) =>
    String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const i = (name, size = "row") => (name ? QIcons.icon(name, { size }) : "");
  const brand = () => `<span class="brand">${QLogo.mark({ size: 20 })}${QWordmark.wordmark({ height: 9 })}</span>`;
  // Descriptions remain available to assistive technology even when the popover is closed.
  const tip = (text) => `data-tip aria-description="${esc(text)}"`;
  // Adjacent headings name a count. A fraction carries its own meaning inside the task button.
  const tally = (count, cls = "", total) => {
    // the app's count (ChangesList.tsx): plain meta numbers, no plate
    const classes = [...new Set(["task-count", ...cls.split(" ").filter(Boolean)])].join(" ");
    if (total == null) return `<span class="${classes}">${count}</span>`;
    return `<span class="${classes}" role="img" aria-label="子任务已完成 ${count} 项，共 ${total} 项">${count}/${total}</span>`;
  };
  const statusMark = (state) =>
    `<span data-state="${state}" aria-hidden="true">${i(state === "working" ? "stage-active" : "clock", "row")}</span>`;
  const help = (label, text) =>
    `<button class="field-help center" type="button" aria-label="${esc(label)}说明" ${tip(text)}><span aria-hidden="true">?</span></button>`;
  const tool = (icon, label, act, cls = "", attrs = "") =>
    `<button class="tool ${cls}" title="${label}" aria-label="${label}" data-act="${act}" ${attrs}>${i(icon, cls.includes("mini") ? "row" : "control")}</button>`;
  const btn = (text, act, icon, cls = "", attrs = "") =>
    `<button class="btn ${cls}" data-act="${act}" ${attrs}>${i(icon, cls.includes("mini") ? "inline" : "row")}${text}</button>`;
  const modifier = navigator.platform.startsWith("Mac") ? "Meta" : "Control";
  const keycap = (key, mod = false) => `<kbd aria-hidden="true" class="kbd">${mod ? (modifier === "Meta" ? "⌘ " : "Ctrl ") : ""}${esc(key)}</kbd>`;
  // Short keys are scoped to their open menu. There are no global letter shortcuts.
  const actions = (label, items, compact = false, icon = "more") => {
    const attrs = 'aria-haspopup="menu" aria-expanded="false" aria-keyshortcuts="Shift+F10"';
    const trigger = compact
      ? tool(icon, label, "actions", "mini", attrs)
      : btn("操作", "actions", "more", "mini ghost", `aria-label="${esc(label)}" ${attrs}`);
    return trigger + `<div class="menu action-pop" popover="auto" role="menu" aria-label="${esc(label)}">
      ${items.map(([text, act, icon, key, mod]) => {
        const keys = key ? ` aria-keyshortcuts="${mod ? modifier + "+" : ""}${key}"` : "";
        return `<button class="menu-item${act.startsWith("delete") ? " destructive" : ""}" role="menuitem" tabindex="-1" data-act="${act}"${keys}>
          ${i(icon)}<span class="nm">${text}</span>${key ? keycap(key, mod) : ""}</button>`;
      }).join("")}</div>`;
  };
  const toggle = (label, on = true, act = "toggle") =>
    `<button class="toggle" role="switch" aria-label="${label}" aria-checked="${on}" data-act="${act}"></button>`;
  const seg = (items, current, action = "select", label = "") =>
    `<div class="${action === "tab" ? "tabs" : "seg"}"${label ? ` role="group" aria-label="${esc(label)}"` : ""}>${items.map(([key, name, icon]) => {
      const text = action === "tab" ? `<span class="tab-label" data-label="${esc(name)}">${esc(name)}</span>` : name;
      return `<button data-act="${action}" data-key="${key}" aria-pressed="${key === current}">${i(icon, "row")}${text}</button>`;
    }).join("")}</div>`;
  const team = {
    lead: ["director", "负责人", "claude", "Opus 5.5"],
    mira: ["hedgehog", "桌面应用", "claude", "Sonnet 5.5"],
    kai: ["fox", "后端与同步", "codex", "GPT-6.3 Astra"],
    iris: ["butterfly", "视觉设计", "agy", "Gemini 4"],
    otto: ["seal", "基础设施", "codex", "GPT-6.2 Sol"],
    rex: ["tapir", "性能调试", "codex", "GPT-6.3 Astra"],
    vic: ["bear", "系统维护", "claude", "Sonnet 5.5"],
    stella: ["hare", "界面设计", "codex", "GPT-6.3 Astra"],
    tess: ["badger", "验收测试", "claude", "Sonnet 5.5"],
  };
  const av = (name, size = 30, label = name) =>
    `<span class="av ${size < 40 ? "is-small" : "big"}" style="--s:${size}px" title="${esc(label)}">${QAvatars.portrait(team[name]?.[0] || name)}</span>`;
  const query = new URLSearchParams(location.search);
  const root = document.documentElement;
  // Keep the user's choice separate from the palette currently on screen.
  const light = matchMedia("(prefers-color-scheme: light)");
  const prefs = {
    theme: "graphite",
    locale: ["zh-CN", "en"].includes(query.get("locale")) ? query.get("locale") : "system",
  };
  function setTheme(value) {
    prefs.theme = ["paper", "system"].includes(value) ? value : "graphite";
    root.dataset.theme = prefs.theme === "paper" || (prefs.theme === "system" && light.matches) ? "paper" : "graphite";
  }
  setTheme(query.get("theme"));
  light.addEventListener("change", () => {
    if (prefs.theme === "system") setTheme("system");
  });
  // Match the desktop preference. A shared preview link may opt into reduced motion.
  root.dataset.motion = query.get("motion") === "reduce" ? "reduce" : "full";
  const reduced = () => root.dataset.motion === "reduce";
  const token = (k) =>
    getComputedStyle(root)
      .getPropertyValue("--" + k)
      .trim();
  // Motion tokens are static. Read once, including when a minifier writes 200ms as .2s.
  const motionTokens = new Map();
  function motionToken(key) {
    if (!motionTokens.has(key)) {
      const value = token(key);
      if (value) motionTokens.set(key, value);
    }
    return motionTokens.get(key);
  }
  const ms = (key) => {
    if (typeof key === "number") return key;
    const value = motionToken(key) || "0ms";
    return parseFloat(value) * (/\ds$/.test(value) ? 1000 : 1);
  };
  const animate = (el, frames, duration = "step", ease = "ease", lag = 0) => {
    if (!el || reduced()) return;
    return el.animate(frames, {
      duration: ms(duration),
      easing: motionToken(ease),
      delay: lag,
      fill: "backwards",
    });
  };
  // Align from the right so carry digits enter without moving the other columns.
  function roll(node, value) {
    const next = String(value);
    const prev = node.dataset.value ?? node.textContent;
    if (next === prev) return;
    node.dataset.value = next;
    node.setAttribute("aria-label", next);
    if (reduced()) {
      node.textContent = next;
      return;
    }
    node.innerHTML = [...next]
      .map((ch, j) => {
        const before = prev[j + prev.length - next.length] ?? "";
        if (ch === before || !/\d/.test(ch)) return esc(ch);
        return `<span class="reel" aria-hidden="true"><span>${esc(before)}</span><span>${ch}</span></span>`;
      })
      .join("");
    all(".reel", node).forEach((r) => {
      const run = animate(r.firstElementChild, [{ translate: "0 0" }, { translate: "0 -100%" }]);
      animate(r.lastElementChild, [{ translate: "0 100%" }, { translate: "none" }]);
      run.onfinish = () => r.replaceWith(r.lastElementChild.textContent);
    });
  }
  const shownName = (name) => name === "boss" ? "你" : name[0].toUpperCase() + name.slice(1);
  const paneState = (text, state = "empty", detail = "", actions = "") =>
    `<div class="pane-state" data-state="${state}" role="${state === "failed" ? "alert" : "status"}">
      <p>${esc(text)}</p>${detail ? `<small>${esc(detail)}</small>` : ""}${actions}
    </div>`;
  // What is out of the way, behind one line at the end of its list (ui/QuietLine.tsx).
  // `open` is undefined where the line opens a window instead of unfolding in place.
  const quietLine = (text, count, act, open, detail = "") =>
    `<button class="quiet-line" data-act="${act}" ${open === undefined ? 'aria-haspopup="dialog"' : `aria-expanded="${open}"`}>
      <span class="clip">${esc(text)}</span>${count === undefined ? "" : `<span class="board-count">${count}</span>`}${detail ? `<span class="quiet-detail clip">${esc(detail)}</span>` : ""}${i("chevron-right")}</button>`;
  const sections = {};
  return {
    $,
    all,
    esc,
    i,
    brand,
    tip,
    tally,
    statusMark,
    help,
    tool,
    btn,
    toggle,
    keycap,
    actions,
    modifier,
    seg,
    team,
    av,
    query,
    root,
    prefs,
    setTheme,
    reduced,
    token,
    ms,
    animate,
    roll,
    shownName,
    paneState,
    quietLine,
    sections,
  };
})();
