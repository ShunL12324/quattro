(() => {
  const { $, all, i, btn, tool, esc, animate, root } = Q;
  const now = Date.now();
  setInterval(() => {
    if (document.hidden) return;
    all(".working [data-seconds], .steps:has(.rhythm) [data-seconds], .profile [data-seconds]").forEach((el) => {
      Q.roll(el, Q.duration(Number(el.dataset.seconds) + Math.floor((Date.now() - now) / 1000)));
    });
  }, 1000);
  // End the first view at the open row. If room is scarce, scroll the team,
  // keeping the five tabs reachable. Measure final heights, even mid-transition.
  function fitMember(member) {
    const list = member.closest(".team-list");
    if (!list) return;
    const panel = list.closest(".panel");
    const rows = all(".member", list);
    const limit = Math.max(200, Math.floor(panel.clientHeight * 0.6));
    const before = rows.slice(0, rows.indexOf(member));
    const stride = (row) => $(".member-summary", row).offsetHeight;
    const header = $(".section-title", list).offsetHeight + 14;
    const offset = header + before.reduce((s, row) => s + stride(row), 0);
    const height = stride(member) + $(".member-body", member).offsetHeight;
    // Keep the controls clear of both fades, with space for the tabs and a task below.
    const cap = Math.max(limit, Math.min(height + 34, panel.clientHeight - 196));
    let start = 0;
    if (offset + height + 6 > cap) {
      start = offset;
      for (const row of before.reverse()) {
        if (offset - start + stride(row) + height + 34 > cap) break;
        start -= stride(row);
      }
    }
    // Keep the top item clear of the scroll fade, including at compact heights.
    if (start > 0) start -= Math.max(0, Math.min(28, cap - height - 6));
    list.style.setProperty("--team-cap", Math.min(cap, offset - start + height + 6) + "px");
    const align = () => list.scrollTo({ top: start, behavior: Q.reduced() ? "instant" : "smooth" });
    align();
    if (!Q.reduced())
      member.querySelector(".unfold").addEventListener(
        "transitionend",
        () => {
          if (member.classList.contains("open")) align();
        },
        { once: true },
      );
  }
  addEventListener("resize", () => all(".team-list .open").forEach(fitMember));
  function toast(app, text) {
    if (!app) return;
    $(".toast", app)?.remove();
    app.insertAdjacentHTML("beforeend", `<div class="toast" role="status">${esc(text)}</div>`);
    const el = $(".toast", app);
    setTimeout(() => el.remove(), 2000);
  }
  function select(button) {
    const seg = button.closest(".seg");
    if (!seg) return;
    const old = $("[aria-pressed=true]", seg);
    if (old === button) return;
    // Finish a previous slide before measuring a rapid keyboard change.
    seg.slide?.finish();
    const dx = old.offsetLeft - button.offsetLeft;
    old.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-pressed", "true");
    // Move only the backing, never the glyph or label.
    if (!Q.reduced()) {
      const bg = document.createElement("span");
      bg.style.cssText = `position:absolute;inset:3px auto 3px ${button.offsetLeft}px;width:${button.offsetWidth}px;background:var(--surface-float);border-radius:11px;z-index:-1;`;
      seg.append(bg);
      button.style.background = "transparent";
      const run = animate(
        bg,
        [
          { transform: `translateX(${dx}px)`, width: old.offsetWidth + "px" },
          { transform: `translateX(${dx * 0.18}px) scaleX(1.1)` },
          { transform: "none" },
        ],
        "step",
        "ease",
      );
      seg.slide = run;
      run.onfinish = () => {
        if (seg.slide === run) seg.slide = null;
        bg.remove();
        button.style.background = "";
      };
    }
  }
  function dismiss(app) {
    $(".shade", app)?.remove();
    all(".canvas,.rail,.chrome", app).forEach((el) => (el.inert = false));
  }
  const end = (app) => {
    const history = $(".history", app);
    if (history) history.scrollTop = history.scrollHeight;
  };
  function show(app, key, id) {
    if (!app || !$(".panel", app)) return;
    dismiss(app);
    app.classList.toggle("wide", Q.wide(key));
    app.classList.remove("collapsed");
    $(".panel", app).inert = false;
    select($(`.panel .seg [data-key="${Q.panelKey(key)}"]`, app));
    const body = $(".panel-content", app);
    body.innerHTML = Q.panelContent(key, id, app.finishedTasks);
    body.scrollTop = 0;
    body.refreshEdges?.();
    animate(body, [
      { opacity: 0, transform: "translateX(10px)" },
      { opacity: 1, transform: "none" },
    ]);
    if (Q.wide(key)) $("button", body)?.focus({ preventScroll: true });
  }
  function inputState(box) {
    const area = $("textarea", box),
      value = area.value.trim(),
      send = $("[data-act=send]", box);
    const valid = value || $(".file-chip", box);
    send.disabled = !valid;
    send.classList.toggle("primary", !!valid);
    const targets = [
      ...new Set([...value.matchAll(/@(\w+)/g)].map((m) => m[1]).filter((n) => Object.hasOwn(Q.team, n))),
    ];
    const reply = $(".replying", box);
    if (reply && reply.dataset.name !== "boss" && !targets.includes(reply.dataset.name))
      targets.push(reply.dataset.name);
    $(".target", box).textContent = valid ? "发给 " + (targets.join("、") || "lead") : "";
    $(".picker", box)?.remove();
    const match = value.match(/@([a-z]*)$/i);
    if (match && area.value === value) {
      box.insertAdjacentHTML("beforeend", Q.picker());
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
    const decision = $(".decision.open", app || box);
    if (decision && $(".replying", box)?.dataset.ask === "true") answer(decision, text);
    const stream = app && $(".stream", app);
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
      $(".composer textarea", app)?.focus({ preventScroll: true });
    }
  }
  document.addEventListener("input", (e) => {
    const box = e.target.closest(".composer");
    if (box) inputState(box);
    if (e.target.matches("[data-filter]")) {
      const list = e.target.nextElementSibling;
      all("button", list).forEach(
        (el) => (el.hidden = !el.textContent.toLowerCase().includes(e.target.value.toLowerCase())),
      );

      list.lastElementChild.hidden = !!$("button:not([hidden])", list);
    }
  });
  document.addEventListener("keydown", (e) => {
    const app = e.target.closest(".desktop") || $(".desktop");
    if (e.key === "Escape") {
      const picker = $(".picker");
      if (picker) picker.remove();
      else if (app && $(".shade", app)) dismiss(app);
      else if (app?.classList.contains("wide")) show(app, $(".seg [aria-pressed=true]", app).dataset.key);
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
      case "toggle":
        b.setAttribute("aria-checked", b.getAttribute("aria-checked") !== "true");
        break;
      case "motion":
        root.dataset.motion = Q.reduced() ? "full" : "reduce";
        if (Q.reduced()) Q.finishMotion();
        all('[role="switch"][data-act=motion]').forEach((el)=>el.setAttribute("aria-checked",Q.reduced()));
        Q.toolbar?.();
        break;
      case "theme":
        root.dataset.theme = key || (root.dataset.theme === "paper" ? "graphite" : "paper");
        select(b);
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
      case "retry":
        member.outerHTML = Q.member(member.dataset.name, "busy");
        break;
      case "profile":
        go("member", $(".group-head h2", app || document)?.textContent, member?.dataset.name);
        break;
      case "chat":
        go("chat", $(".group-head h2", app || document)?.textContent);
        break;
      case "group":
        go("chat", b.title);
        break;
      case "remoteGroup":
        go("chat", Q.groups[4][0]);
        break;
      case "dismiss":
        dismiss(app);
        break;
      case "confirm":
        dismiss(app);
        toast(app, "已在预览中确认");
        break;
      case "panel":
        $(".panel", app).inert = app.classList.toggle("collapsed");
        break;
      case "back":
        show(app, Q.panelKey($(".panel .seg [aria-pressed=true]", app).dataset.key));
        break;
      case "tab":
        show(app, key);
        break;
      case "complete":
        Q.complete(b);
        break;
      case "task":
      case "libraryDoc":
      case "diff":
      case "preview":
        app ? show(app, act, id) : go(act);
        break;
      case "cite":
        area.value += "#card-" + id + " ";
        area.focus();
        inputState(box);
        break;
      case "question":
        $(".decision", app)?.scrollIntoView({ block: "center", behavior: Q.reduced() ? "instant" : "smooth" });
        break;
      case "choose": {
        const d = b.closest(".decision");
        all("[data-choice]", d).forEach((x) => x.setAttribute("aria-pressed", x === b));
        $("[data-act=answer]", d).disabled = false;
        break;
      }
      case "answer":
        answer(b, Q.choices[$("[aria-pressed=true]", b.closest(".decision")).dataset.choice]);
        break;
      case "reply": {
        if (!box) return go("decision");
        const name = member?.dataset.name || "lead";
        $(".replying", box)?.remove();
        $(".staged", box).insertAdjacentHTML(
          "afterbegin",
          `<span class="replying line meta" data-name="${name}" data-ask="${!!b.closest(".decision")}">回复 ${name}${tool("close", "取消回复", "remove", "mini")}</span>`,
        );
        area.focus();
        break;
      }
      case "attach":
        if (!$(".file-chip", box)) $(".staged", box).insertAdjacentHTML("beforeend", Q.fileChip());
        inputState(box);
        break;
      case "remove":
        b.parentElement.remove();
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
      case "send":
        send(box, app);
        break;
      case "copy":
        navigator.clipboard.writeText($(".text", member).innerText).then(
          () => toast(app, "已复制"),
          () => toast(app, "未能访问剪贴板"),
        );
        break;
      default:
        if (app) toast(app, "设计预览 · 不会更改本机数据");
    }
  });
  Object.assign(Q, { show, answer, toast, select, fitMember });
})();
