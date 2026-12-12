// Boots the spec: renders every registered section into its <section>, then wires
// shared behavior (nav highlight, theme/motion switches, press feedback, window fit).
(() => {
  const { animate, $, $$, SPRING, hydrate, fitWindows } = Q;

  for (const { id, render } of Q.sections) {
    const el = document.getElementById(id);
    if (!el) continue;
    try { render(el); } catch (err) { console.error(`section ${id}:`, err); }
  }
  hydrate();
  for (const { id, after } of Q.sections) { try { after?.(); } catch (err) { console.error(`section ${id} (after):`, err); } }
  hydrate(); // content created by after() hooks
  const fit = () => { fitWindows(); Q.K.fitApps(); };
  fit();
  addEventListener("resize", fit);
  document.fonts?.ready.then(fit);

  // nav: brand, and a highlight that glides to the section in view
  $("#navBrand").innerHTML = QLogo.mark({ size: 20 }) + `<span style="color:var(--text-2)">${QWordmark.wordmark({ height: 9 })}</span>`;
  const hl = $("#navHl"), links = $$("#navList a");
  const move = (a, spring = true) => animate(hl, { y: a.offsetTop }, spring ? SPRING.snappy : { duration: 0 });
  move(links[0], false);
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    links.forEach((l) => { const on = l.getAttribute("href") === "#" + e.target.id; l.classList.toggle("on", on); if (on) move(l); });
  }), { rootMargin: "-40% 0px -55% 0px" });
  $$("main > section[id]").forEach((s) => io.observe(s));

  $("#themeSwitch").onclick = () => {
    const h = document.documentElement;
    h.dataset.theme = h.dataset.theme === "graphite" ? "paper" : "graphite";
    $("#themeName").textContent = h.dataset.theme === "graphite" ? "Graphite · 深色" : "Paper · 浅色";
    document.dispatchEvent(new Event("themechange"));
  };
  $("#motionSwitch").onclick = () => {
    const h = document.documentElement;
    h.dataset.motion = h.dataset.motion === "full" ? "reduce" : "full";
    $("#motionName").textContent = h.dataset.motion === "full" ? "动效 · 完整" : "动效 · 减少（预览）";
  };

  // press feedback is pure CSS (css/controls.css): a tone step + a 1px settle, no scaling

  // group rails: one highlight glides between items
  $$(".rail-list").forEach((list) => {
    // Enters in place (no slide from the last spot), then tracks the pointer with a stiff, non-bouncing spring.
    const h = $(".rail-hl", list);
    let shown = false;
    $$(".rail-item", list).forEach((it) => it.addEventListener("pointerenter", () => {
      animate(h, { y: it.offsetTop }, shown ? SPRING.follow : { duration: 0 });
      if (!shown) animate(h, { opacity: 1 }, { duration: 0.08 });
      shown = true;
    }));
    list.addEventListener("pointerleave", () => { shown = false; animate(h, { opacity: 0 }, { duration: 0.14 }); });
  });
})();
