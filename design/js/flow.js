/* Shared motion for direct manipulation. Read in-flight positions before replacing content. */
(() => {
  const { $, all, animate, reduced } = Q;
  function arrive(node, dx = 0, dy = 8, delay = 0) {
    return animate(
      node,
      [
        { opacity: 0, translate: `${dx}px ${dy}px` },
        { opacity: 1, translate: "none" },
      ],
      "step",
      "ease",
      delay,
    );
  }
  function cascade(nodes, delay = 0) {
    if (reduced()) return;
    nodes.forEach((el, index) => arrive(el, 0, 9, delay + Math.min(index, 6) * 32));
  }
  // One inert outgoing layer per viewport. The live panel receives clicks throughout.
  function depart(host, direction) {
    if (!host || reduced()) return;
    host.outgoing?.remove();
    const r = host.getBoundingClientRect();
    const copy = host.cloneNode(true);
    copy.inert = true;
    copy.setAttribute("aria-hidden", "true");
    copy.classList.add("outgoing");
    copy.style.cssText = `position:fixed;left:${r.x}px;top:${r.y}px;width:${r.width}px;height:${r.height}px;margin:0;overflow:hidden;z-index:3`;
    document.body.append(copy);
    copy.scrollTop = host.scrollTop;
    host.outgoing = copy;
    const run = animate(
      copy,
      [
        { opacity: getComputedStyle(host).opacity, translate: "none" },
        { opacity: 0, translate: `${-direction * 16}px 0`, filter: "blur(3px)" },
      ],
      145,
      "ease",
    );
    run.onfinish = run.oncancel = () => {
      copy.remove();
      if (host.outgoing === copy) host.outgoing = null;
    };
  }
  function swap(host, html, direction = 1, scroll = 0) {
    depart(host, direction);
    host.innerHTML = html;
    host.scrollTop = scroll;
    host.refreshEdges?.();
    host.arrival?.cancel();
    host.arrival = arrive(host, 20 * direction, 0, 55);
  }
  function select(button) {
    const seg = button?.closest(".seg");
    if (!seg) return;
    const old = $("[aria-pressed=true]", seg);
    if (old === button) return;
    const anchor = (item) => $(".panel-tab-label", item) || item;
    const first = ($(".thumb", seg) || anchor(old)).getBoundingClientRect();
    old.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-pressed", "true");
    seg.slide?.cancel();
    $(".thumb", seg)?.remove();
    seg.removeAttribute("data-sliding");
    if (reduced() || !button.offsetWidth) return;
    const end = anchor(button).getBoundingClientRect();
    const bounds = seg.getBoundingClientRect();
    const bg = document.createElement("span");
    bg.className = "thumb";
    bg.style.cssText = `left:${end.left - bounds.left}px;top:${end.top - bounds.top}px;width:${end.width}px;height:${end.height}px`;
    seg.append(bg);
    seg.setAttribute("data-sliding", "");
    const run = animate(
      bg,
      [
        { transform: `translate(${first.x - end.x}px,${first.y - end.y}px) scale(${first.width / end.width},1)` },
        { transform: "none" },
      ],
      "step",
      "ease",
    );
    seg.slide = run;
    run.onfinish = run.oncancel = () => {
      if (bg.isConnected) seg.removeAttribute("data-sliding");
      bg.remove();
    };
  }
  function enter(app, previous) {
    if (reduced()) return;
    const source = $(".group-row.selected", app);
    if (previous && source) {
      const d = previous.y - source.getBoundingClientRect().y;
      // Limit travel to one row. A switch should not replay the initial entrance.
      const distance = Math.sign(d) * Math.min(Math.abs(d), source.offsetHeight);
      const slide = animate(source, [{ translate: `0 ${distance}px` }, { translate: "none" }], "fade", "ease");
      slide.effect.pseudoElement = "::before";
      arrive($(".group-head", app), 0, d > 0 ? -10 : 10);
      return;
    }
    const rows = all(".stream > .message", app).slice(-4);
    cascade(rows, 35);
    cascade(all(".team-list .member", app), 45);
    cascade(all(".board-head,.stage[open] .task-card", app).slice(0, 5), 110);
    all(".dial .earned", app).forEach((c, j) =>
      animate(
        c,
        [{ strokeDasharray: "0 360" }, { strokeDasharray: c.getAttribute("stroke-dasharray") }],
        "shift",
        "ease",
        210 + j * 92,
      ),
    );
    const last = rows.at(-1);
    if (last?.dataset.name === "kai") Q.streamText(last, 250);
  }
  // Keep the original conversation, draft, scroll positions and task state alive underneath.
  function openProfile(app, name, button) {
    const canvas = $(".canvas", app);
    if (!$(".conversation", app)) return;
    dismiss(app);
    $(".profile.leaving", app)?.remove();
    if ($(".profile", app)) return;
    app.origin = button;
    const row = Q.roster(app.dataset.page).find(([id]) => id === name);
    const member = button?.closest(".member");
    const status = member?.dataset.status || row?.[1];
    const run = member?.liveRun || row?.[2]?.run;
    $(".main-body", canvas).insertAdjacentHTML("beforeend", Q.profile(name || "mira", status, run));
    canvas.classList.add("inspecting");
    all(".conversation,.panel,[data-act=panel]", app).forEach((node) => (node.inert = true));
    const profile = $(".profile", canvas);
    cascade(all(".profile-in > *", profile), 55);
    arrive(profile, 30, 0);
    $("button", profile).focus({ preventScroll: true });
  }
  function closeProfile(app) {
    const profile = $(".inspecting .profile", app);
    if (!profile) return false;
    const canvas = profile.closest(".canvas");
    canvas.classList.remove("inspecting");
    $(".conversation", canvas).inert = false;
    $(".panel", canvas).inert = app.classList.contains("collapsed");
    $("[data-act=panel]", app).inert = false;
    app.origin?.focus({ preventScroll: true });
    app.origin = null;
    arrive($(".conversation", app), -14, 0, 50);
    leave(profile, 22);
    return true;
  }
  function leave(el, dx = 0) {
    if (!el) return;
    el.inert = true;
    el.classList.add("leaving");
    const run = animate(
      el,
      [{ opacity: getComputedStyle(el).opacity }, { opacity: 0, translate: `${dx}px 0` }],
      "fade",
    );
    if (run) run.onfinish = run.oncancel = () => el.remove();
    else el.remove();
  }
  function dismiss(app) {
    const shade = $(".shade:not(.leaving)", app);
    if (!shade) return;
    const dialog = $(".sheet-dialog", shade);
    dialog.stopEdges?.();
    animate(
      dialog,
      [{ transform: getComputedStyle(dialog).transform }, { transform: "translateY(10px) scale(.975)" }],
      "fade",
    );
    leave(shade);
    all(".canvas,.rail,.chrome", app).forEach((el) => (el.inert = false));
    if ($(".dock-toggle", app)) $(".dock-toggle", app).inert = !!$(".inspecting", app);
    app.launcher?.focus({ preventScroll: true });
    app.launcher = null;
  }
  function morph(el, change) {
    const start = el.getBoundingClientRect().height;
    el.resizing?.cancel();
    change();
    const end = el.offsetHeight;
    if (Math.abs(start - end) > 1)
      el.resizing = animate(el, [{ height: start + "px" }, { height: end + "px" }], "shift", "flow");
  }
  // A box whose content changes shape, as a member row going idle ↔ working: read before the
  // change, played after it. Pieces marked [data-keep] stay and glide to their new place; the rest
  // leaves as a still copy over the box, fading out while the new pieces fade in; and the space the
  // box takes glides to its new height: the boxes after it slide (a translate, so the compositor
  // carries it through a busy frame, added to any other box's, so several flipping at once add up)
  // and the box's clip follows its edge. The box lays out its new content at once, so a flip back
  // mid-way starts from what is on screen. Nothing under reduced motion.
  const STILL = ["opacity", "rotate", "translate", "scale", "transform", "filter"];
  const BLEED = 8;
  // from a box's top to where the next box shows, both as drawn; the box's height for the last
  const spaceOf = (el) =>
    (el.nextElementSibling?.getBoundingClientRect().top ?? el.getBoundingClientRect().bottom) -
    el.getBoundingClientRect().top;
  function reshapeFrom(el) {
    if (!el || reduced()) return;
    const space = spaceOf(el);
    const kept = new Map(
      all("[data-keep]", el)
        .filter((n) => !n.closest(".outgoing"))
        .map((n) => [n.dataset.keep, n.getBoundingClientRect()]),
    );
    // the copy keeps how each moving piece looks right now: a turning mark, a piece still arriving
    const copy = el.cloneNode(true);
    const from = all("*", el),
      to = all("*", copy);
    for (const a of el.getAnimations({ subtree: true })) {
      const target = a.effect?.target;
      if (!target || target === el || a.effect.pseudoElement) continue;
      const twin = to[from.indexOf(target)];
      const style = getComputedStyle(target);
      for (const p of STILL) twin?.style.setProperty(p, style.getPropertyValue(p));
    }
    for (const n of all(".outgoing, [popover]", copy)) n.remove();
    for (const n of all("[data-keep]", copy)) n.style.visibility = "hidden";
    for (const n of [copy, ...all("[id]", copy)]) n.removeAttribute("id");
    copy.removeAttribute("aria-current");
    copy.setAttribute("aria-hidden", "true");
    copy.inert = true;
    copy.classList.add("outgoing");
    return () => {
      el.reshaping?.forEach((a) => a.cancel());
      const gap = space - spaceOf(el);
      const runs = [];
      if (Math.abs(gap) > 0.5) {
        const clip = (bottom) => `inset(-${BLEED}px -${BLEED}px ${bottom}px -${BLEED}px)`;
        runs.push(animate(el, [{ clipPath: clip(-gap) }, { clipPath: clip(0) }], "shift", "flow"));
        for (let n = el.nextElementSibling; n; n = n.nextElementSibling) {
          const slide = animate(n, [{ translate: `0 ${gap}px` }, { translate: "0 0" }], "shift", "flow");
          slide.effect.composite = "add";
          runs.push(slide);
        }
      }
      for (const n of all("[data-keep]", el)) {
        const was = kept.get(n.dataset.keep);
        if (!was || n.closest(".outgoing")) continue;
        const now = n.getBoundingClientRect();
        const dx = was.x - now.x,
          dy = was.y - now.y;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)
          runs.push(animate(n, [{ translate: `${dx}px ${dy}px` }, { translate: "none" }], "shift", "flow"));
      }
      const arriving = (box) =>
        [...box.children].flatMap((c) =>
          c.matches("[data-keep], [popover], .outgoing") ? [] : $("[data-keep]", c) ? arriving(c) : [c],
        );
      for (const n of arriving(el))
        runs.push(
          animate(n, [{ opacity: 0 }, { opacity: 1 }], "step", "ease", 40),
        );
      el.reshaping = runs;
      Object.assign(copy.style, {
        position: "absolute",
        left: -el.clientLeft + "px",
        top: -el.clientTop + "px",
        width: el.offsetWidth + "px",
        margin: "0",
        boxSizing: "border-box",
        background: "none",
        boxShadow: "none",
        zIndex: "1",
      });
      el.append(copy);
      const fade = animate(copy, [{ opacity: 1 }, { opacity: 0 }], "step", "cross");
      if (fade) fade.onfinish = fade.oncancel = () => copy.remove();
      else copy.remove();
    };
  }
  function reshape(el, change) {
    const play = reshapeFrom(el);
    change();
    play?.();
  }
  Object.assign(Q, { arrive, cascade, swap, select, enter, openProfile, closeProfile, dismiss, morph, reshape });
})();
