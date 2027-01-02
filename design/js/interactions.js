(() => {
  const { $, all, i, btn, tool, esc, root } = Q;
  // One top-layer tooltip for the desktop and handbook, including clipped and scrollable panels.
  const bubble = document.createElement("div");
  bubble.className = "info-tip";
  bubble.popover = "manual";
  bubble.setAttribute("role", "tooltip");
  document.body.append(bubble);
  let anchor, timer;
  function hideTip() {
    clearTimeout(timer);
    if (bubble.matches(":popover-open")) bubble.hidePopover();
    anchor = null;
  }
  function updateTip(el, text) {
    el.setAttribute("aria-description", text);
    if (el === anchor && bubble.matches(":popover-open")) bubble.textContent = text;
  }
  function showTip(el, delay = 0) {
    hideTip();
    anchor = el;
    timer = setTimeout(() => {
      if (!el.isConnected || !el.getClientRects().length || (delay && !el.matches(":hover"))) return hideTip();
      bubble.textContent = el.getAttribute("aria-description");
      bubble.showPopover();
      const r = el.getBoundingClientRect(), w = bubble.offsetWidth, h = bubble.offsetHeight;
      // Anchor hints inside the content column whenever there is room.
      const box = el.closest(".work-list, .sheet-dialog, .stream, .team-list")?.getBoundingClientRect();
      const x = r.left + (r.width - w) / 2;
      const local = box && box.width >= w + 16 ? Math.max(box.left + 8, Math.min(box.right - w - 8, x)) : x;
      const y = r.bottom + h + 16 <= innerHeight ? r.bottom + 6 : r.top - h - 6;
      bubble.style.left = Math.max(8, Math.min(innerWidth - w - 8, local)) + "px";
      bubble.style.top = Math.max(8, y) + "px";
    }, delay);
  }
  document.addEventListener("pointerover", (e) => {
    const el = e.target.closest("[data-tip]");
    if (e.pointerType === "touch" || el === anchor) return;
    if (el) showTip(el, 350);
    else if (e.target === bubble) clearTimeout(timer);
  });
  document.addEventListener("pointerout", (e) => {
    if (!anchor || anchor.contains(e.relatedTarget) || e.relatedTarget === bubble) return;
    if (!anchor.contains(e.target) && e.target !== bubble) return;
    clearTimeout(timer);
    timer = setTimeout(hideTip, 120);
  });
  document.addEventListener("focusin", (e) => {
    const el = e.target.closest("[data-tip]");
    if (el && e.target.matches(":focus-visible")) showTip(el);
  });
  document.addEventListener("focusout", (e) => {
    if (anchor?.contains(e.target)) hideTip();
  });
  document.addEventListener("click", (e) => {
    const button = e.target.closest(".field-help, button.event-text");
    if (button) showTip(button);
    else if (e.target !== bubble) hideTip();
  });
  // Ignore background chat scrolls and the scroll into view that precedes keyboard focus.
  document.addEventListener("scroll", (e) => {
    if (anchor && e.target.contains(anchor) && bubble.matches(":popover-open")) hideTip();
  }, true);
  window.addEventListener("resize", hideTip);
  window.addEventListener("blur", hideTip);
  // Native light dismissal and top-layer placement also work inside scroll masks.
  function openActions(trigger) {
    const menu = trigger.nextElementSibling;
    // Register the trigger so light dismissal doesn't close and reopen it on a second press.
    trigger.popoverTargetElement = menu;
    if (menu.matches(":popover-open")) return closeActions(menu);
    menu.onbeforetoggle = (e) => trigger.setAttribute("aria-expanded", String(e.newState === "open"));
    menu.showPopover({ source: trigger });
    const r = trigger.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight;
    const panel = trigger.closest(".panel")?.getBoundingClientRect();
    const x = trigger.closest(".folder-actions")?.getBoundingClientRect().left ?? Math.max(panel ? panel.left + 8 : 8, r.right - w);
    const y = r.bottom + h + 12 <= innerHeight ? r.bottom + 4 : r.top - h - 4;
    menu.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + "px";
    menu.toggleAttribute("data-above", y < r.top);
    menu.style.top = Math.max(8, y) + "px";
    menu.firstElementChild.focus({ preventScroll: true });
  }
  function closeActions(menu) {
    menu.hidePopover();
    menu.previousElementSibling.focus({ preventScroll: true });
  }
  function focusMessage(row) {
    row.tabIndex = -1;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "center", behavior: Q.reduced() ? "instant" : "smooth" });
    row.classList.add("flash");
    row.addEventListener("animationend", () => row.classList.remove("flash"), { once: true });
  }
  document.addEventListener("scroll", (e) => {
    const menu = $(".action-pop:popover-open");
    if (menu && e.target.contains(menu.previousElementSibling)) menu.hidePopover();
  }, true);
  window.addEventListener("resize", () => $(".action-pop:popover-open")?.hidePopover());
  const now = Date.now();
  setInterval(() => {
    if (document.hidden) return;
    all(".working [data-seconds], .steps:has(.rhythm) [data-seconds], .profile [data-seconds]").forEach((el) => {
      if (el.closest('[data-away], [data-page="reconnecting"]')) return;
      const seconds = Number(el.dataset.seconds) + Math.floor((Date.now() - now) / 1000);
      if (el.classList.contains("elapsed")) {
        const text = Q.elapsed(seconds);
        if (el.textContent !== text) {
          const row = el.closest(".member-summary");
          if (row) updateTip(row, row.getAttribute("aria-description").replace(Q.workDuration(el.textContent), Q.workDuration(text)));
          el.textContent = text;
        }
      } else Q.roll(el, Q.duration(seconds));
    });
  }, 1000);
  // The members viewport is independent of the fold. Measure the body at its
  // final size before revealing it, then let the grid own the entire transition.
  function fitMember(member) {
    const list = member.closest(".team-list");
    if (!list) return;
    const rows = all(".member", list);
    const style = getComputedStyle(list);
    const inset = parseFloat(style.paddingBlockStart);
    const bottom = parseFloat(style.paddingBlockEnd);
    const fade = parseFloat(style.getPropertyValue("--team-fade"));
    const stride = (row) => $(".member-summary", row).offsetHeight;
    const before = rows.slice(0, rows.indexOf(member));
    const offset = inset + before.reduce((s, row) => s + stride(row), 0);
    const neighbour = before.at(-1) || rows[1];
    const cap = list.clientHeight;
    // Keep a full neighbour whenever the list is taller than the six-row minimum.
    const reserve = neighbour && rows.length > 6 ? stride(neighbour) : 0;
    const progress = $(".progress", member);
    const body = $(".member-body", member);
    if (progress) {
      const fixed = stride(member) + body.offsetHeight - progress.offsetHeight;
      const room = Math.max(20, cap - fixed - reserve - fade - bottom);
      progress.style.maxHeight = room + "px";
    }
    const bodyHeight = body.offsetHeight;
    const height = stride(member) + bodyHeight;
    let start = 0;
    if (offset + height + bottom > cap) {
      start = offset;
      for (const row of before.reverse()) {
        if (offset - start + stride(row) + height + fade + bottom > cap) break;
        start -= stride(row);
      }
      start = Math.max(0, start - fade);
    }
    // Scroll with the expanding grid. An early scrollTo would clamp to the
    // collapsed list's range and require a second slide after the reveal.
    cancelAnimationFrame(list.fitFrame);
    const fold = $(".unfold", member);
    const from = list.scrollTop;
    const initial = fold.offsetHeight;
    function align() {
      if (!member.isConnected || !member.classList.contains("open")) return;
      const folding = !Q.reduced() && fold.getAnimations().some((a) => a.transitionProperty === "grid-template-rows");
      const fraction = folding && bodyHeight > initial ? (fold.offsetHeight - initial) / (bodyHeight - initial) : 1;
      list.scrollTop = from + (start - from) * fraction;
      if (folding) list.fitFrame = requestAnimationFrame(align);
    }
    align();
  }
  addEventListener("resize", () => all(".team-list .open").forEach(fitMember));
  function feedback(app, text, host) {
    if (!app) return;
    const row = host || $(".chrome", app) || $(".heading-in", app);
    if (!row) return;
    $(".inline-status", row)?.remove();
    const note = document.createElement("span");
    note.className = "inline-status clip";
    note.setAttribute("role", "status");
    note.textContent = text;
    const spacer = $(":scope > .fill", row);
    if (spacer) spacer.after(note);
    else row.append(note);
    setTimeout(() => note.remove(), 2000);
  }
  function failure(app, text) {
    if (!app) return;
    $(".failure", app)?.remove();
    app.insertAdjacentHTML(
      "beforeend",
      `<div class="failure line" role="alert">${i("warning", "row")}<span class="fill">${esc(text)}</span>${tool("close", "关闭", "closeFailure", "mini")}</div>`,
    );
    Q.iconMotion($(".failure .ic-warning", app), true);
  }
  const { select, dismiss } = Q;
  const end = (app) => {
    const history = $(".history", app);
    if (history) history.scrollTop = history.scrollHeight;
  };
  function show(app, key, id) {
    if (!app || !$(".panel", app)) return;
    dismiss(app);
    const seg = $(".panel .tabs", app);
    const active = $("[aria-pressed=true]", seg);
    const next = $('[data-key="' + Q.panelKey(key) + '"]', seg);
    const body = $(".panel-content", app);
    const inDetail = app.classList.contains("wide") || $(".task-detail", body);
    const detail = Q.wide(key) || key === "task";
    const back = inDetail && !detail;
    app.panelPositions ??= {};
    if (!inDetail) app.panelPositions[active.dataset.key] = body.scrollTop;
    if (key === "board" && app.dataset.page === "historyBoard") {
      key = "historyBoard";
      app.panelPositions.historyBoard = app.panelPositions.board;
    }
    app.classList.toggle("wide", Q.wide(key));
    app.classList.remove("collapsed", "no-panel");
    $(".panel", app).inert = false;
    select(next);
    Q.swap(body, Q.panelContent(key, id, app.finishedTasks, app.library), back, app.panelPositions[key] || 0);
    if (key === "group") Q.bindGroup(app);
    if (key === "task") Q.related(app);
    if (key === "board" || key === "historyBoard") {
      const { total, done } = $(".dial", body).dataset;
      if (done === total) Q.celebrate($(".board", body));
    }
    if (back) next.focus({ preventScroll: true });
    if (detail) $("button", body)?.focus({ preventScroll: true });
  }
  // Scroll only the history. Keep the disclosure visible when its content is taller than the pane.
  document.addEventListener("toggle", (e) => {
    const steps = e.target;
    if (!steps.matches("details.steps[open]")) return;
    const history = steps.closest(".history");
    if (!history) return;
    // ::details-content can grow without a transition event. Match the revealed
    // height on each frame and stop as soon as the content fits, or the user scrolls.
    const cancel = new AbortController();
    let frame;
    function stop() {
      cancelAnimationFrame(frame);
      watch.disconnect();
      cancel.abort();
    }
    const watch = new ResizeObserver(() => {
      if (!steps.open || !steps.isConnected || !history.clientHeight) return stop();
      const box = history.getBoundingClientRect(), row = steps.getBoundingClientRect();
      const room = row.top - box.top - 44;
      const delta = Math.min(row.bottom - box.bottom + 16, room);
      // Read both edges before scrolling so they belong to the same coordinate space.
      const revealed = row.bottom >= steps.lastElementChild.getBoundingClientRect().bottom - 1;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (steps.open && steps.isConnected && delta > 0) history.scrollTop += delta;
        if (room < 1 || revealed) stop();
      });
    });
    for (const type of ["wheel", "pointerdown", "keydown"]) {
      history.addEventListener(type, stop, { passive: true, signal: cancel.signal });
    }
    watch.observe(steps);
  }, true);
  function closePicker(picker) {
    if (!picker) return;
    picker.inert = true;
    const { opacity, translate } = getComputedStyle(picker);
    const exit = Q.animate(picker, [{ opacity, translate }, { opacity: 0, translate: "var(--menu-offset)" }], "touch", "exit");
    if (exit) exit.onfinish = () => picker.remove();
    else picker.remove();
  }
  function inputState(box) {
    if (box.closest("[data-away]") && box.dataset.compose === "error") box.dataset.compose = "empty";
    const area = $("textarea", box),
      value = area.value.trim(),
      send = $("[data-act=send]", box);
    const valid = value || $(".file-chip", box);
    send.disabled = !valid;
    send.classList.toggle("primary", !!valid);
    const roster = Q.roster(box.closest(".desktop")?.dataset.page);
    const targets = [
      ...new Set([...value.matchAll(/@([a-z][\w-]*)/gi)].map((m) => m[1].toLowerCase()).filter((n) => roster.some(([name]) => name === n))),
    ];
    const reply = $(".replying", box);
    if (reply && reply.dataset.name !== "boss" && !targets.includes(reply.dataset.name))
      targets.push(reply.dataset.name);
    $(".composer-target", box).textContent = valid ? "发给 " + (targets.map(Q.shownName).join("、") || "Lead") : "";
    const picker = $(".picker:not([inert])", box);
    const match = area.value.match(/@([\w-]*)$/);
    if (!match) return closePicker(picker);
    const prefix = match[1].toLowerCase();
    if (!roster.some(([name]) => name.startsWith(prefix))) return closePicker(picker);
    if (!picker) {
      $(".picker[inert]", box)?.remove();
      box.insertAdjacentHTML("beforeend", Q.picker(roster));
    }
    const list = $(".picker-list", box);
    let first = true;
    for (const item of all("button", list)) {
      item.hidden = !item.dataset.name.startsWith(prefix);
      item.classList.toggle("hover", first && !item.hidden);
      if (!item.hidden) first = false;
    }
    list.scrollTop = 0;
  }
  function updateDecision(source) {
    const card = source.closest(".decision");
    const reply = $(".decision-reply", card);
    if (source !== reply) reply.value = "";
    all("[data-choice]", card).forEach((choice, j) => {
      choice.setAttribute("aria-checked", choice === source);
      choice.tabIndex = choice === source || (source === reply && !j) ? 0 : -1;
    });
    $("[data-act=answer]", card).disabled = source === reply && !reply.value.trim();
  }
  function send(box, app) {
    const area = $("textarea", box),
      text = area.value.trim(),
      file = $(".file-chip", box);
    if (!text && !file) return;
    if (app?.hasAttribute("data-away")) {
      box.dataset.compose = "error";
      $(".composer-target", box).textContent = "电脑离线，消息未发送";
      area.focus({ preventScroll: true });
      return;
    }
    const stream = app && $(".stream", app);
    if (stream) {
      // the boss's earlier messages keep their receipt line without the readers
      stream.querySelectorAll(":scope > .own").forEach((own) => own.classList.add("earlier"));
      stream.insertAdjacentHTML("beforeend", Q.message("boss", esc(text), "刚刚", file ? Q.sheet() : ""));
      Q.arrive(stream.lastElementChild, 0, 12);
    }
    box.replaceWith(document.createRange().createContextualFragment(Q.composer()));
    if (app) {
      end(app);
      $(".composer textarea", app)?.focus({ preventScroll: true });
    }
  }
  async function previewUpdate(button, app) {
    button.disabled = true;
    button.setAttribute("role", "status");
    $(".rail .update-dot", app)?.remove();
    for (const status of ["下载中", "下载中 36%", "下载中 72%", "下载中 100%", "正在重启"]) {
      button.textContent = status;
      await Q.delay(status === "正在重启" ? 1050 : 560);
      if (!button.isConnected) return;
    }
    button.remove();
    const install = $(".sheet-dialog [data-act=previewUpdate]", app);
    if (install) install.outerHTML = btn("检查更新", "updates", "retry", "mini");
    app.dataset.page = "chat";
    feedback(app, "更新预览结束");
  }
  document.addEventListener("change", (e) => {
    if (e.target.matches("[data-engine], [data-model]")) {
      Q.modelChanged(e.target.closest(".sheet-dialog"), e.target.hasAttribute("data-engine"));
    }
    if (!e.target.matches("[data-locale]")) return;
    Q.prefs.locale = e.target.value;
    Q.toolbar?.();
  });
  document.addEventListener("input", (e) => {
    if (e.target.matches(".decision-reply")) return updateDecision(e.target);
    const box = e.target.closest(".composer");
    if (box) inputState(box);
  });
  document.addEventListener("keydown", (e) => {
    const app = e.target.closest(".desktop") || $(".desktop");
    const menu = e.target.closest(".action-pop");
    if (menu) {
      const items = all("button", menu);
      const index = items.indexOf(e.target);
      if (e.key === "Tab") {
        closeActions(menu);
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      const key = e.key;
      const choice = items.find((item) => item.getAttribute("aria-keyshortcuts") === key.toUpperCase());
      if (choice) choice.click();
      else if (key === "Escape") closeActions(menu);
      else if (key === "Home") items[0].focus();
      else if (key === "End") items.at(-1).focus();
      else if (key === "ArrowUp" || key === "ArrowDown")
        items[(index + items.length + (key === "ArrowDown" ? 1 : -1)) % items.length].focus();
      else return;
      e.preventDefault();
      return;
    }
    if (e.shiftKey && e.key === "F10") {
      const scope = e.target.closest(".message, .member, .library-list, .doc-reader, .group-fields, .row-setting, .failure-report");
      const trigger = scope && $('[data-act="actions"]', scope);
      if (trigger) {
        e.preventDefault();
        openActions(trigger);
        return;
      }
    }
    if (e.target.matches("[data-choice]") && !e.isComposing) {
      const choices = all("[data-choice]", e.target.closest(".choices"));
      const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (dir) {
        e.preventDefault();
        const next = choices[(choices.indexOf(e.target) + dir + choices.length) % choices.length];
        next.focus();
        next.click();
        return;
      }
    }
    const form = e.target.closest(".sheet-dialog");
    if (form && !e.isComposing && (e.ctrlKey || e.metaKey) && e.key === "Enter" && $("[data-submit]", form)) {
      e.preventDefault();
      $("[data-submit]", form).click();
      return;
    }
    if (app?.findKey?.(e)) return;
    if (e.key === "Escape") {
      if (bubble.matches(":popover-open")) return hideTip();
      if (e.target.closest(".decision-list:popover-open")) return;
      const picker = $(".picker:not([inert])", e.target.closest(".composer") || document);
      if (app && $(".shade", app)) dismiss(app);
      else if (picker) closePicker(picker);
      else if (app && (app.classList.contains("wide") || $(".task-detail", app))) show(app, $(".work-list > .tabs [aria-pressed=true]", app).dataset.key);
      else if (app) $(".member.open .member-summary", app)?.click();
    }
    if (e.target.matches(".composer textarea") && !e.isComposing) {
      const list = all(".picker:not([inert]) button:not([hidden])", e.target.closest(".composer"));
      if (list.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        const cur = list.findIndex((b) => b.classList.contains("hover"));
        list.forEach((b) => b.classList.remove("hover"));
        const next = list[(cur + list.length + (e.key === "ArrowDown" ? 1 : -1)) % list.length];
        next.classList.add("hover");
        next.scrollIntoView({ block: "nearest" });
      }
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing && e.target.matches(".decision-reply")) {
      e.preventDefault();
      if (e.target.value.trim()) $("[data-act=answer]", e.target.closest(".decision")).click();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.target.matches(".composer textarea")) {
      e.preventDefault();
      const box = e.target.closest(".composer");
      (
        $(".picker:not([inert]) button.hover:not([hidden])", box) ||
        $(".picker:not([inert]) button:not([hidden])", box) ||
        $("[data-act=send]", box)
      ).click();
    }
    if (app && (e.ctrlKey || e.metaKey) && e.key === "k") {
      e.preventDefault();
      Q.modal(app, "palette");
    }
    if (app && (e.ctrlKey || e.metaKey) && e.key === "\\") {
      e.preventDefault();
      $("[data-act=panel]", app)?.click();
    }
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]"),
      app = e.target.closest(".desktop");
    if (e.target.matches(".shade")) dismiss(app);
    if (!b) return;
    const { act, key, id } = b.dataset;
    if (act === "actions") {
      e.preventDefault();
      return openActions(b);
    }
    const menu = b.closest(".action-pop");
    if (menu) closeActions(menu);
    if (act === "copy") return;
    const box = b.closest(".composer") || (app && $(".composer", app)),
      area = box && $("textarea", box);
    const member = b.closest("[data-name]");
    const go = (page, group, name) => (app ? Q.mount(app.parentElement, page, group, name) : Q.jump?.(page));
    if (Object.hasOwn(Q.dialogs, act))
      return app ? Q.modal(app, act) : go(act === "art" ? "libraryDoc" : act === "log" ? "member" : act === "finished" ? "historyBoard" : act);
    switch (act) {
      case "tour":
        Q.jump("story");
        break;
      case "select":
        select(b);
        break;
      case "autoUpdate":
      case "allowRemote":
        Q.prefs[act] = b.getAttribute("aria-checked") !== "true";
        b.setAttribute("aria-checked", String(Q.prefs[act]));
        break;
      case "logView":
        select(b);
        all("[data-log]", b.closest(".sheet-dialog, .profile-log")).forEach((view) => (view.hidden = view.dataset.log !== key));
        break;
      case "refreshModels": {
        const status = $('[role="status"]', b.parentElement);
        if (status.dataset.pending) break;
        const source = status.textContent;
        status.dataset.pending = "true";
        status.textContent = "已刷新";
        Q.delay(1200).then(() => {
          status.textContent = source;
          delete status.dataset.pending;
        });
        break;
      }
      case "toggle":
        b.setAttribute("aria-checked", b.getAttribute("aria-checked") !== "true");
        break;
      case "motion":
        if (key === root.dataset.motion) break;
        root.dataset.motion = key || (Q.reduced() ? "full" : "reduce");
        // Restoring CSS animations must not replay the open dialog's entrance.
        Q.finishMotion();
        all('.toggle[data-act="motion"]').forEach((el) => el.setAttribute("aria-checked", String(Q.reduced())));
        Q.toolbar?.();
        break;
      case "theme":
        Q.setTheme(key || (root.dataset.theme === "paper" ? "graphite" : "paper"));
        all(`.seg [data-act=theme][data-key="${Q.prefs.theme}"]`).forEach(select);
        Q.toolbar?.();
        break;
      case "expand": {
        const open = member.classList.toggle("open");
        b.setAttribute("aria-expanded", open);
        $(".unfold", member).inert = !open;
        if (open && app) {
          all(".team-list .open", app)
            .filter((row) => row !== member)
            .forEach((row) => $(".member-summary", row).click());
          fitMember(member);
        }
        break;
      }
      case "retryRun":
        if (b.dataset.status) break;
        Q.verify(b, "正在重试", "已重试").then(() => {
          if (!b.isConnected) return;
          const notice = b.closest(".run-notice");
          if (notice.classList.contains("event-line")) {
            notice.outerHTML = Q.system("正在准备新一轮", "stage-active");
            return;
          }
          notice.innerHTML = `<span class="line dim" role="status">${i("stage-active")}正在准备新一轮</span>`;
          Q.arrive(notice);
        });
        break;
      case "editRole":
        Q.editRole(b, member);
        break;
      case "resetSession":
        if (!b.dataset.status) {
          const start = b.innerHTML;
          Q.verify(b, "正在开启", "已开启新会话").then(async () => {
            await Q.delay(1400);
            b.innerHTML = start;
            delete b.dataset.status;
            b.removeAttribute("aria-disabled");
          });
        }
        break;
      case "profile": {
        const name = member?.dataset.name || "mira";
        if (!app) return go("member");
        const row = Q.roster(app.dataset.page).find(([id]) => id === name);
        const source = b.closest(".member");
        const status = source?.dataset.status || row?.[1];
        const run = source?.liveRun || row?.[2]?.run;
        Q.modal(app, "member", { name, status, run });
        if (menu) app.launcher = menu.previousElementSibling;
        break;
      }
      case "findMessage": {
        const row = all(".stream .message", app)[Number(b.dataset.index)];
        dismiss(app);
        if (row) focusMessage(row);
        break;
      }
      case "chat":
        go("chat", app?.groupKey);
        break;
      case "group":
        if (b.classList.contains("selected") && $(".conversation", app)) return;
        go("chat", b.dataset.group);
        break;
      case "remoteGroup":
        go("chat", Q.groups[4][0]);
        break;
      case "forgetHost": {
        const local = app.hasAttribute("data-away") || $(".group-head .host-label", app) ? Q.groups[0][0] : null;
        app.setAttribute("data-forgotten", "");
        const next = local ? Q.mount(app.parentElement, "chat", local) : app;
        Q.modal(next, "remote");
        break;
      }
      case "dismiss":
        dismiss(app);
        break;
      case "closeFailure":
        b.closest(".failure").remove();
        break;
      case "confirm": {
        const row = app.launcher?.closest(".library-actions, .doc-actions, .member-tools");
        dismiss(app);
        feedback(app, "预览已确认", row);
        break;
      }
      case "copyCode":
      case "copySample":
      case "download":
        // These controls give their own progress feedback in examples.js.
        break;
      case "rail":
        app.classList.toggle("compact");
        break;
      case "decision":
        go("decision");
        break;
      case "folderFiles":
        show(app, "files");
        break;
      case "copyFolder": {
        const link = $(".folder-link", app);
        // Only preview the feedback. Do not put example paths on the clipboard.
        $("svg", link).outerHTML = i("check", "row");
        clearTimeout(link.restoreIcon);
        link.restoreIcon = setTimeout(() => $("svg", link).outerHTML = i("folder", "row"), 1200);
        break;
      }
      case "openFolder":
        feedback(app, "预览 · 打开工作目录", $(".folder-actions", app));
        break;
      case "panel":
        $(".panel", app).inert = app.classList.toggle("collapsed");
        app.classList.toggle("no-panel", app.classList.contains("collapsed"));
        break;
      case "back":
        if (!app) return;
        show(app, Q.panelKey($(".panel .tabs [aria-pressed=true]", app).dataset.key));
        break;
      case "tab":
        if (!app) return select(b);
        if (b.getAttribute("aria-pressed") === "true" && !app.classList.contains("wide") && !$(".task-detail", app)) break;
        show(app, key);
        break;
      case "complete": {
        const verify = $("[data-act=verifyTask]", b.closest(".task-card"));
        if (verify) verify.click();
        else Q.complete(b);
        break;
      }
      case "task":
      case "organize":
      case "libraryDoc":
      case "diff":
      case "preview":
        app ? show(app, act, id) : go(act);
        break;
      case "previewMedia":
        Q.openMedia(app, "videoFile", Q.mediaFiles.indexOf(id));
        break;
      case "playVideo":
        Q.openMedia(app, "videoChat");
        break;
      case "taskStatus":
        Q.taskStatus(app, id);
        break;
      case "cite":
        if (app.clientWidth <= 965 && !app.classList.contains("collapsed")) $('[data-act="panel"]', app).click();
        if (area.value && !/\s$/.test(area.value)) area.value += " ";
        area.value += "#card-" + id + " ";
        area.focus();
        inputState(box);
        break;
      case "question":
        app.jumpToDecision(b.dataset.index);
        break;
      case "choose":
        updateDecision(b);
        break;
      case "answer":
        Q.respond(b);
        break;
      case "reply": {
        if (!box) return go("decision");
        const name = member?.dataset.name || "lead";
        $(".replying", box)?.remove();
        $(".staged", box).insertAdjacentHTML(
          "afterbegin",
          `<span class="replying line meta" data-name="${name}">回复 ${Q.shownName(name)}${tool("close", "取消回复", "remove", "mini")}</span>`,
        );
        Q.arrive($(".replying", box), 0, 8);
        area.focus();
        break;
      }
      case "attach":
        if (!$(".file-chip", box)) {
          const staged = $(".staged", box);
          Q.morph(staged, () => staged.insertAdjacentHTML("beforeend", Q.fileChip()));
          Q.arrive($(".file-chip", box), -10, 6);
        }
        inputState(box);
        break;
      case "remove":
        Q.morph($(".staged", box), () => b.parentElement.remove());
        inputState(box);
        break;
      case "at":
        area.value += "@";
        area.focus();
        inputState(box);
        break;
      case "mention":
        area.value = area.value.replace(/@[\w-]*$/, "@" + b.dataset.name + " ");
        area.focus();
        inputState(box);
        break;
      case "save":
        if (app) Q.storeFile(app, $(".sheet", member));
        else go("library");
        break;
      case "updates":
        Q.verify(b, "正在检查", "已是最新版");
        break;
      case "previewUpdate":
        dismiss(app);
        previewUpdate($(".release-note", app), app);
        break;
      case "send":
        send(box, app);
        break;
      case "verifyTask":
        if (!b.dataset.status && !b.closest(".board").hasAttribute("aria-busy")) {
          const board = b.closest(".board");
          board.inert = true;
          Q.verify(b, "正在验证", "验证通过").then(async () => {
            await Q.delay(320);
            if (!b.isConnected) return;
            const row = b.closest(".task-card");
            Q.morph(row, () => b.parentElement.remove());
            board.inert = false;
            Q.complete($(".task-state", row));
          });
        }
        break;
      case "toChat":
        if (app) {
          if (app.clientWidth < 965) $("[data-act=panel]", app)?.click();
          area.focus({ preventScroll: true });
          Q.arrive(box, 0, 5);
        }
        break;
      default:
        if (app) feedback(app, Q.prefs.locale === "en" ? "Preview only" : "仅预览", b.closest(".library-actions, .doc-actions, .row-setting, .member-tools"));
    }
  });
  Object.assign(Q, { show, feedback, failure, select, fitMember, updateTip, focusMessage });
})();
