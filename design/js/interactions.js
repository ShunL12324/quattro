(() => {
  const { $, all, i, btn, tool, esc, animate, root } = Q;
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
    const x = Math.max(panel ? panel.left + 8 : 8, r.right - w);
    const y = r.bottom + h + 12 <= innerHeight ? r.bottom + 4 : r.top - h - 4;
    menu.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + "px";
    menu.style.top = Math.max(8, y) + "px";
    menu.firstElementChild.focus({ preventScroll: true });
  }
  function closeActions(menu) {
    menu.hidePopover();
    menu.previousElementSibling.focus({ preventScroll: true });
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
        if (el.textContent !== text) el.textContent = text;
      } else Q.roll(el, Q.duration(seconds));
    });
  }, 1000);
  // Reserve space for the fixed title, a neighbouring row and the task tabs.
  // Only the middle of the card scrolls when the details exceed the available height.
  function fitMember(member) {
    const list = member.closest(".team-list");
    if (!list) return;
    const panel = list.closest(".panel");
    const rows = all(".member", list);
    const surface = list.parentElement;
    const title = $(".section-title", surface);
    const header = title.offsetHeight + parseFloat(getComputedStyle(title).marginTop);
    const style = getComputedStyle(list);
    const inset = parseFloat(style.paddingBlockStart);
    const bottom = parseFloat(style.paddingBlockEnd);
    const fade = parseFloat(style.getPropertyValue("--team-fade"));
    const stride = (row) => $(".member-summary", row).offsetHeight;
    const before = rows.slice(0, rows.indexOf(member));
    const offset = inset + before.reduce((s, row) => s + stride(row), 0);
    const neighbour = before.at(-1) || rows[1];
    const reserve = neighbour ? stride(neighbour) : 0;
    // The list usually uses at most 60% of the column. Leave at least 180px for the work area.
    const limit = Math.floor(panel.clientHeight * 0.6);
    const available = panel.clientHeight - 180 - header;
    const progress = $(".progress", member);
    const body = $(".member-body", member);
    const fixed = stride(member) + body.offsetHeight - progress.offsetHeight;
    let room = Math.max(80, available - fixed - reserve - fade - bottom);
    // When usage opens at the bottom, start the viewport at a whole step.
    if ($(".usage:not([hidden])", progress) && progress.scrollHeight > room) {
      const origin = progress.getBoundingClientRect().top - progress.scrollTop;
      for (const step of all(".recent .line, .member-tools", progress)) {
        const remaining = progress.scrollHeight - Math.round(step.getBoundingClientRect().top - origin);
        if (remaining <= room) {
          room = remaining;
          break;
        }
      }
    }
    progress.style.maxHeight = room + "px";
    const bodyHeight = body.offsetHeight;
    const height = stride(member) + bodyHeight;
    const cap = Math.min(available, Math.max(limit - header, height + reserve + fade + bottom));
    let start = 0;
    if (offset + height + bottom > cap) {
      start = offset;
      for (const row of before.reverse()) {
        if (offset - start + stride(row) + height + fade + bottom > cap) break;
        start -= stride(row);
      }
      start = Math.max(0, start - fade);
    }
    const next = before.length ? 0 : reserve;
    const visible = Math.min(cap, offset - start + height + next + bottom);
    surface.style.setProperty("--team-cap", header + visible + "px");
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
      // Closing usage can shrink the surface after the fold stops, changing the scroll limit.
      const resizing = !Q.reduced() && surface.getAnimations().some((a) => a.transitionProperty === "max-height");
      if (folding || resizing) list.fitFrame = requestAnimationFrame(align);
      else list.refreshEdges?.();
    }
    align();
  }
  addEventListener("resize", () => all(".team-list .open").forEach(fitMember));
  function feedback(app, text, host) {
    if (!app) return;
    const row = host || $(".chrome", app);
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
      `<div class="failure line" role="alert">${i("warning", 16)}<span class="fill">${esc(text)}</span>${tool("close", "关闭", "closeFailure", "mini")}</div>`,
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
    const seg = $(".panel .seg", app);
    const active = $("[aria-pressed=true]", seg);
    const next = $('[data-key="' + Q.panelKey(key) + '"]', seg);
    const body = $(".panel-content", app);
    const inDetail = app.classList.contains("wide") || $(".task-detail", body);
    const detail = Q.wide(key) || key === "task";
    const back = inDetail && !detail;
    const direction = back || (!detail && active.offsetLeft > next.offsetLeft) ? -1 : 1;
    app.panelPositions ??= {};
    if (!inDetail) app.panelPositions[active.dataset.key] = body.scrollTop;
    if (key === "board" && app.dataset.page === "historyBoard") {
      key = "historyBoard";
      id = app.doneShown;
      app.panelPositions.historyBoard = app.panelPositions.board;
    }
    app.classList.toggle("wide", Q.wide(key));
    app.classList.remove("collapsed");
    $(".panel", app).inert = false;
    select(next);
    Q.swap(body, Q.panelContent(key, id, app.finishedTasks, app.library), direction, app.panelPositions[key] || 0);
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
    function stop() {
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
      if (delta > 0) history.scrollTop += delta;
      if (room < 1 || revealed) stop();
    });
    for (const type of ["wheel", "pointerdown", "keydown"]) {
      history.addEventListener(type, stop, { passive: true, signal: cancel.signal });
    }
    watch.observe(steps);
  }, true);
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
      ...new Set([...value.matchAll(/@(\w+)/g)].map((m) => m[1]).filter((n) => roster.some(([name]) => name === n))),
    ];
    const reply = $(".replying", box);
    if (reply && reply.dataset.name !== "boss" && !targets.includes(reply.dataset.name))
      targets.push(reply.dataset.name);
    $(".target", box).textContent = valid ? "发给 " + (targets.join("、") || "lead") : "";
    $(".picker", box)?.remove();
    const match = value.match(/@([a-z]*)$/i);
    if (match && area.value === value) {
      box.insertAdjacentHTML("beforeend", Q.picker(roster));
      all(".picker button", box).forEach((el) => (el.hidden = !el.dataset.name.startsWith(match[1])));
      if (!$(".picker button:not([hidden])", box)) $(".picker", box).remove();
      else $(".picker button:not([hidden])", box).classList.add("hover");
    }
  }
  const answer = Q.respond;
  function send(box, app) {
    const area = $("textarea", box),
      text = area.value.trim(),
      file = $(".file-chip", box);
    if (!text && !file) return;
    if (app?.hasAttribute("data-away")) {
      box.dataset.compose = "error";
      $(".target", box).textContent = "电脑离线，消息未发送";
      area.focus({ preventScroll: true });
      return;
    }
    const decision = $(".replying", box)?.request;
    if (decision?.isConnected && text) answer(decision, text);
    const stream = app && $(".stream", app);
    const previous = stream?.lastElementChild,
      top = previous?.getBoundingClientRect().top;
    if (stream) {
      stream.insertAdjacentHTML("beforeend", Q.message("boss", esc(text), "刚刚", file ? Q.sheet() : ""));
      animate(
        stream.lastElementChild,
        [
          { opacity: 0.3, transform: "translateY(10px)" },
          { opacity: 1, transform: "none" },
        ],
        "step",
        "settle",
      );
    }
    box.replaceWith(document.createRange().createContextualFragment(Q.composer()));
    if (app) {
      end(app);
      if (previous) {
        const dy = Math.min(160, top - previous.getBoundingClientRect().top);
        animate(stream, [{ translate: "0 " + dy + "px" }, { translate: "none" }], "shift", "flow");
        Q.arrive($(".receipt", stream.lastElementChild), 0, 4, 210);
      }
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
      Q.modelChanged(e.target.closest(".profile-in, .sheet-dialog"), e.target.hasAttribute("data-engine"));
    }
    if (!e.target.matches("[data-locale]")) return;
    Q.prefs.locale = e.target.value;
    Q.toolbar?.();
  });
  document.addEventListener("input", (e) => {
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
      const scope = e.target.closest(".message, .member, .library-list, .doc-reader, .group-fields, .row-setting");
      const trigger = scope && $('[data-act="actions"]', scope);
      if (trigger) {
        e.preventDefault();
        openActions(trigger);
        return;
      }
    }
    const form = e.target.closest(".sheet-dialog");
    if (form && !e.isComposing && (e.ctrlKey || e.metaKey) && e.key === "Enter" && $("[data-submit]", form)) {
      e.preventDefault();
      $("[data-submit]", form).click();
      return;
    }
    if (e.key === "Escape") {
      if (bubble.matches(":popover-open")) return hideTip();
      if (e.target.closest(".decision-list:popover-open")) return;
      const picker = $(".picker");
      if (app && $(".shade", app)) dismiss(app);
      else if (picker) picker.remove();
      else if (app && Q.closeProfile(app)) return;
      else if (app && (app.classList.contains("wide") || $(".task-detail", app))) show(app, $(".work-list > .seg [aria-pressed=true]", app).dataset.key);
      else if (app) $(".member.open .member-summary", app)?.click();
    }
    if (e.target.matches(".composer textarea") && !e.isComposing) {
      const list = all(".picker button:not([hidden])", e.target.closest(".composer"));
      if (list.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        const cur = list.findIndex((b) => b.classList.contains("hover"));
        list.forEach((b) => b.classList.remove("hover"));
        list[(cur + list.length + (e.key === "ArrowDown" ? 1 : -1)) % list.length].classList.add("hover");
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.target.matches(".composer textarea")) {
      e.preventDefault();
      const box = e.target.closest(".composer");
      (
        $(".picker button.hover:not([hidden])", box) ||
        $(".picker button:not([hidden])", box) ||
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
      return app ? Q.modal(app, act) : go(act === "art" ? "libraryDoc" : act === "log" ? "member" : act);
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
        all("[data-log]", b.closest(".sheet-dialog")).forEach((view) => (view.hidden = view.dataset.log !== key));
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
      case "usage": {
        const expanded = b.getAttribute("aria-expanded") !== "true";
        b.setAttribute("aria-expanded", expanded);
        const progress = $(".progress", member);
        $(".usage", progress).hidden = !expanded;
        if (app) fitMember(member);
        progress.scrollTop = expanded ? progress.scrollHeight : 0;
        break;
      }
      case "retry":
        member.outerHTML = Q.member(member.dataset.name, "busy");
        break;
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
      case "profile":
        if (app && $(".conversation", app)) return Q.openProfile(app, member?.dataset.name, menu?.previousElementSibling || (b.closest(".shade") && app.launcher) || b);
        go("member", app?.groupKey, member?.dataset.name);
        break;
      case "findMessage": {
        const row = all(".stream .message", app)[Number(b.dataset.index)];
        dismiss(app);
        if (!row) break;
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: "center", behavior: Q.reduced() ? "instant" : "smooth" });
        row.classList.add("flash");
        row.addEventListener("animationend", () => row.classList.remove("flash"), { once: true });
        break;
      }
      case "chat":
        if (app && Q.closeProfile(app)) return;
        go("chat", app?.groupKey);
        break;
      case "group":
        if (b.classList.contains("selected") && $(".conversation", app)) return Q.closeProfile(app);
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
      case "panel":
        $(".panel", app).inert = app.classList.toggle("collapsed");
        break;
      case "back":
        if (!app) return;
        show(app, Q.panelKey($(".panel .seg [aria-pressed=true]", app).dataset.key));
        break;
      case "tab":
        if (b.getAttribute("aria-pressed") === "true" && !app?.classList.contains("wide") && !$(".task-detail", app)) break;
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
      case "moreTasks":
        Q.moreTasks(b);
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
      case "choose": {
        const d = b.closest(".decision");
        all("[data-choice]", d).forEach((x) => x.setAttribute("aria-pressed", x === b));
        $("[data-act=answer]", d).disabled = false;
        break;
      }
      case "answer": {
        const card = b.closest(".decision");
        const choice = $("[aria-pressed=true]", card).dataset.choice;
        answer(b, Q.requests[card.dataset.request].choices[choice]);
        break;
      }
      case "reply": {
        if (!box) return go("decision");
        const name = member?.dataset.name || "lead";
        $(".replying", box)?.remove();
        $(".staged", box).insertAdjacentHTML(
          "afterbegin",
          `<span class="replying line meta" data-name="${name}" data-ask="${!!b.closest(".decision")}">回复 ${name}${tool("close", "取消回复", "remove", "mini")}</span>`,
        );
        const reply = $(".replying", box);
        reply.request = b.closest(".decision");
        if (reply.request) {
          const subject = $("h3", reply.request).textContent;
          reply.title = subject;
          $("button", reply).insertAdjacentHTML("beforebegin", `<span class="clip"> · ${esc(subject)}</span>`);
        }
        Q.arrive(reply, 0, 8);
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
        area.value = area.value.replace(/@\w*$/, "@" + b.dataset.name + " ");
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
        if (app) feedback(app, "仅预览", b.closest(".library-actions, .doc-actions, .row-setting, .member-tools"));
    }
  });
  Object.assign(Q, { show, answer, feedback, failure, select, fitMember });
})();
