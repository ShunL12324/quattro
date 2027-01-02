// Message quick actions: ghost buttons under a message, shown while it is hovered or focused. Reply quotes this exact message; copy confirms in place.
(() => {
  const { $, I, animate, SPRING } = Q;
  const bar = () => `<div class="msg-actions" role="toolbar" aria-label="消息操作">
    <button class="icon-btn" data-act="reply" title="回复这条（R）">${I("reply", "inline")}</button>
    <button class="icon-btn" data-act="copy" title="复制">${I("copy", "inline")}</button>
    <button class="icon-btn" data-act="more" title="更多：复制链接 · 转成任务">${I("more", "inline")}</button>
  </div>`;

  // Toolbars are added lazily, so messages inserted later (live answers) get one too.
  // Members: under the text (in the lane below it). Boss: beside the bubble.
  const slot = (msg) => $(".msg-main", msg) || msg;
  const ensure = (msg) => {
    const host = slot(msg);
    if (host && !$(".msg-actions", msg)) host.insertAdjacentHTML("beforeend", bar());
  };
  document.addEventListener("pointerover", (e) => {
    const msg = e.target.closest?.(".chat .msg");
    if (msg && !msg.contains(e.relatedTarget)) ensure(msg);
  });

  const textOf = (msg) => ($(".msg-body", msg) || $(".bubble", msg))?.innerText.trim() || "";
  const authorOf = (msg) => $(".msg-name", msg)?.textContent || "你";
  document.addEventListener("click", async (e) => {
    const btn = e.target.closest?.(".msg-actions [data-act]");
    if (!btn) return;
    const msg = btn.closest(".msg");
    if (btn.dataset.act === "copy") {
      try { await navigator.clipboard.writeText(textOf(msg)); } catch { /* clipboard may be blocked on file:// */ }
      btn.innerHTML = I("check", "inline");
      btn.classList.add("done");
      setTimeout(() => { btn.innerHTML = I("copy", "inline"); btn.classList.remove("done"); }, 1200);
    } else if (btn.dataset.act === "reply") {
      // The nearest composer opens its reply bar quoting this message; its author is the recipient.
      const win = msg.closest(".win, .board-spec, section");
      const ctx = win && $(".reply-ctx-wrap", win);
      if (!ctx) return;
      const quote = textOf(msg).slice(0, 60);
      ctx.innerHTML = `<div class="reply-ctx"><span class="grow">回复 <b>${authorOf(msg)}</b><span class="q">${quote}</span></span><button class="icon-btn icon-btn--sm" data-act="unreply">${I("close", "inline")}</button></div>`;
      animate(ctx, { height: [ctx.offsetHeight, $(".reply-ctx", ctx).offsetHeight + 8] }, SPRING.gentle);
      animate(msg, { backgroundColor: ["var(--surface-hover)", "rgba(0,0,0,0)"] }, { duration: 0.9 });
    }
  });
  document.addEventListener("click", (e) => {
    const x = e.target.closest?.('[data-act="unreply"]');
    if (!x) return;
    const ctx = x.closest(".reply-ctx-wrap");
    animate(ctx, { height: 0 }, SPRING.gentle);
  });
})();

// Side panel: the title-bar toggle (or Ctrl/⌘ + \ for the window under the pointer)
// slides it away and back. While it is hidden, anything waiting on the boss stays
// visible as an amber count on the toggle, so collapsing never hides a decision.
(() => {
  let lastWin = null;
  document.addEventListener("pointerover", (e) => { lastWin = e.target.closest?.(".win") || lastWin; });
  function toggle(win) {
    const shell = win?.querySelector(".shell--panel");
    if (!shell) return;
    const off = shell.classList.toggle("panel-off");
    const btn = win.querySelector("[data-panel-toggle]");
    btn?.classList.toggle("on", !off);
    btn?.querySelector(".count")?.remove();
    const waiting = off ? win.querySelectorAll(".panel .needs:not(.answered)").length : 0;
    if (waiting) btn.insertAdjacentHTML("beforeend", Q.unread(0, waiting));
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-panel-toggle]");
    if (b) toggle(b.closest(".win"));
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "\\") { e.preventDefault(); toggle(lastWin); }
  });
})();
