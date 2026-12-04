// Page A · group chat + side panel, interactive: answering a decision.
(() => {
  const { animate, $, I, M, SPRING, tile, wait, advance, setOdo, workDot } = Q;

  Q.pages.main = (host) => {
    host.innerHTML = Q.win(`<div class="shell shell--panel">${Q.rail()}<section class="canvas"><div class="chat-col"><div class="chat-scroll">${Q.chatBody(true)}</div>${Q.composerStatic(true)}</div></section>${Q.panel(true)}</div>`);
  };

  const scaleOf = (el) => { const m = getComputedStyle(el.closest(".win")).transform; return m && m !== "none" ? parseFloat(m.slice(7)) : 1; };
  const flash = (el) => animate(el, { backgroundColor: ["var(--line)", "rgba(0,0,0,0)"] }, { duration: 1.2 });

  let busy = false;
  async function reply() {
    if (busy) return; busy = true;
    const ctx = $("#heroCtx"), field = $("#heroField"), send = $("#heroSend");
    // 1. reply context opens above the field: it alone says who this goes to
    ctx.innerHTML = `<div class="reply-ctx"><span class="grow">回复 <b>lead</b> · #14 数据库迁移<span class="q">保留一个版本，还是直接删？</span></span></div>`;
    animate(ctx, { height: [0, $(".reply-ctx", ctx).offsetHeight + 8] }, SPRING.gentle);
    await wait(260);
    // 2. typing
    field.innerHTML = `<span class="tx"></span><span class="caret"></span>`;
    const text = "保留一个版本，下个迭代再删。";
    for (const ch of text) { $(".tx", field).textContent += ch; await wait(28 + Math.random() * 30); }
    send.classList.add("ready"); animate(send, { scale: [0.9, 1] }, SPRING.pop);
    await wait(420);
    // 3. send: press, the arrow launches, the bubble rises out of the composer
    await animate(send, { y: 1 }, { duration: 0.04 }); animate(send, { y: 0 }, { duration: 0.16 });
    const arrow = $(".mv", send);
    animate(arrow, { y: [0, -16], opacity: [1, 0] }, { duration: 0.16, ease: "easeIn" }).then(() => animate(arrow, { y: [12, 0], opacity: [0, 1] }, SPRING.pop));
    const from = field.getBoundingClientRect(), s = scaleOf(field);
    $("#streamEnd").insertAdjacentHTML("beforebegin", `<div class="msg msg--boss" id="heroBubble"><div class="bubble"><div class="bubble-quote">${I("reply", 12)}lead · #14 数据库迁移</div>${text}</div></div>`);
    const b = $("#heroBubble .bubble"), to = b.getBoundingClientRect();
    animate(b, { x: [(from.left - to.left) / s, 0], y: [(from.top - to.top) / s, 0], opacity: [0, 1], scale: [0.96, 1] }, SPRING.gentle);
    field.innerHTML = `<span class="ghost">说你要什么。不 @ 人就交给 lead。</span>`;
    send.classList.remove("ready");
    animate(ctx, { height: 0 }, SPRING.gentle);
    await wait(400);
    // 4. be2 is answering: the reserved line above the composer
    $("#typingSlot").innerHTML = Q.typing("lead", "heroTyping");
    animate($("#heroTyping"), { opacity: [0, 1] }, { duration: 0.1 });
    // 5. the decision is answered in place: a check and "已答复", the plate turns neutral, then folds
    await wait(300);
    const card = $("#askCard");
    card.classList.add("answered");
    $(".needs-actions", card).innerHTML = `<span class="answered-tag">${I("check", 12)}已答复</span>`;
    $("#needsMsg").classList.add("msg--answered");
    await wait(600);
    setOdo($("#askCount .odo"), 0);
    await wait(250);
    const wrap = $("#askWrap");
    animate(wrap, { height: [wrap.offsetHeight, 0], opacity: [1, 0] }, SPRING.gentle);
    await wait(380);
    const empty = $("#askEmpty");
    empty.style.display = "";
    animate(empty, { opacity: [0, 1], y: [4, 0] }, SPRING.gentle);
    // 6. the reply arrives
    await wait(2000);
    const ty = $("#heroTyping");
    await animate(ty, { opacity: 0 }, { duration: 0.1 }); ty.remove();
    $("#streamEnd").insertAdjacentHTML("beforebegin", `<div class="msg" id="heroAnswer">${tile(M.lead)}<div class="msg-main"><div class="msg-head"><span class="msg-name">lead</span><span class="msg-time">14:36</span></div><div class="msg-body">收到。<span class="mention">@be2</span> 保留 <code>users_v1</code> 一个版本，按计划写回填。</div></div></div>`);
    animate($("#heroAnswer"), { opacity: [0, 1], y: [10, 0] }, SPRING.gentle);
  }

  Q.pages.mainWire = () => {
    $("#heroReply").onclick = reply;
    const go = (fn) => () => { $("#pageMain").scrollIntoView({ behavior: "smooth", block: "center" }); setTimeout(fn, 500); };
    $("#playReply").onclick = go(reply);
  };
})();
