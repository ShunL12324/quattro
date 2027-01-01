// This function runs in the browser against static copies of the Shop fixture.
export function arrange({ name, parts }) {
  const one = (s, el = document) => [...el.querySelectorAll(s)].find((e) => e.offsetWidth);
  const node = (markup) => {
    const t = document.createElement("template");
    t.innerHTML = markup.trim();
    return t.content.firstElementChild;
  };
  const panel = one(".tasks-tab");
  const title = one(".conversation-title");
  const closed = name === "closed";
  const cart = name === "check";
  const search = name === "steer";
  const long = name.startsWith("long");
  const asking = name === "ask";
  const rail = one(".thread-pane");
  const list = one(".thread-list", rail);
  const thread = (n) => one(`.thread-row[data-group='${n}']`, list);
  const listSection = (label, ...rows) => {
    const section = node(`<section><h3 class="line-head">${label}</h3></section>`);
    section.append(...rows);
    return section;
  };
  const group = (id, line) => {
    thread(id).querySelector(".thread-preview .clip").textContent = line;
  };
  const more = one(".head-more button").cloneNode(true);
  more.classList.add("mini");
  more.setAttribute("aria-label", "Task actions");
  const chatLink = (label) => `<button class="ol-jump" type="button">${label}</button>`;
  const expand = (label, meta, face, body, id) => {
    const row = node(`<article class="ol-expanded" data-task="${id}">
      <div class="ol-main"><span class="ol-face">${face}</span>
        <button class="ol-description" aria-expanded="true"><b>${label}</b><small>${meta}</small></button>
      </div><div class="ol-details">${body}</div>
    </article>`);
    row.querySelector(".ol-main").append(more);
    return row;
  };

  // Project choices stay within the project even when the work area is folded.
  one(".thread-pane-head").after(
    node(`<nav class="ol-project">
    <button class="btn ghost mini">Members</button><button class="btn ghost mini">Knowledge</button>
  </nav>`),
  );
  // Two questions in two projects and one sign-in to repair on this machine.
  one(".rail .inbox .counter").textContent = "3";
  one(".rail .rail-schedules .counter")?.remove();

  group(2, "Who pays the fee when an order is refunded?");
  group(8, "Sign-in for Antigravity has expired");
  const needs = listSection("Need you", thread(2), thread(8));
  needs.className = "ol-needs";
  const moving = listSection("In progress", thread(6), thread(3));
  const quiet = listSection("Quiet", thread(7), thread(4));
  const history = list.querySelector("[data-part=closed]");
  if (!closed) {
    const result = node(parts.closed);
    result.querySelector(".thread-preview .clip").textContent = "Both prices show in the cart";
    result.classList.remove("selected", "chosen");
    result.classList.add("unread");
    result.removeAttribute("aria-current");
    result.querySelector(".thread-preview").append(node('<span class="thread-new">1</span>'));
    history.querySelector(".board-count").textContent = "3";
    list.replaceChildren(needs, listSection("New result", result), moving, quiet, history);
  } else {
    history.querySelector(".quiet-line").setAttribute("aria-expanded", "true");
    history.querySelector(".quiet-line").removeAttribute("aria-haspopup");
    list.replaceChildren(needs, moving, quiet, history);
  }

  // The short goal and the responsible person belong to every view of this thread.
  const head = node('<span class="ol-name"></span>');
  const who = cart ? "Chen · Languages" : search ? "Hao · Backend" : "Lin · Lead";
  const goal = cart
    ? "The whole shop in both languages by March"
    : search
      ? "Results in under 100 ms while one is typing"
      : "Address, delivery and payment on one page, on every phone";
  const old = title.textContent;
  title.replaceChildren(head);
  head.append(old);
  head.after(node(`<span class="ol-owner">${who}</span>`));
  title.append(node(`<span class="ol-goal">${closed ? "Closed 51 min ago" : goal}</span>`));

  if (closed) {
    const actions = one(".closed-thread-do");
    const end = one(".closed-thread");
    const out = one(".closed-thread-result");
    const summary = node(`<div class="ol-end">
      <div><b>${out.textContent}</b><div class="ol-line">Mei · Frontend</div></div>
    </div>`);
    summary.append(actions);
    end.replaceChildren(summary);
    const selected = thread(20);
    selected.querySelector(".thread-preview").remove();
    selected.querySelector("time")?.remove();
    selected.style.height = selected.style.minHeight = "32px";
  } else if (panel && !search) {
    for (const b of one(".panel-tabs").querySelectorAll("button")) {
      if (["Members", "Knowledge"].includes(b.textContent)) b.remove();
    }
    one(".tasks-goal", panel)?.remove();
    const list = one(".task-tab", panel);
    const face = (id) => one(`[data-task='${id}'] .task-face`, list).innerHTML;
    if (cart) {
      const item = expand(
        "The cart in both languages",
        "Chen · Languages · Updated 1 h ago",
        parts.face,
        parts.record,
        83,
      );
      const finished = one(".task-rest .quiet-line", list);
      finished.setAttribute("aria-expanded", "true");
      finished.removeAttribute("aria-haspopup");
      one(".task-rest", list).append(item);
    } else {
      const ask = one("[data-section=asked]", list);
      const fail = one("[data-section=failed]", list);
      const line = (box, heading, text, jump) => {
        box.querySelector(".task-title").textContent = heading;
        box.querySelector(".task-copy small").className = "clip";
        box.querySelector(".task-copy small").innerHTML = `${text} · <span class="ol-jump">${jump}</span>`;
        box.querySelector(".task-answer")?.remove();
      };
      line(ask, "Refunds from the order page", "Xiaoyu", "Question in chat");
      line(
        fail,
        "Send order mails again after the mail server was away",
        "Dawei",
        "Sign-in for Antigravity has expired",
      );
      const actions = ask.querySelector(".board-stage-list");
      ask.querySelector(".task-section-title").textContent = "Need you";
      actions.append(fail.querySelector(".task-card"));
      fail.remove();
      if (asking) {
        const body = node(parts.question);
        const brief = body.querySelector(".task-summary")?.textContent ?? "";
        const item = expand(
          "Refunds from the order page",
          "Xiaoyu · Payments",
          face(48),
          `<p>${brief}</p>${chatLink("See question in chat")}${parts.record}`,
          48,
        );
        ask.querySelector("[data-task='48']").replaceWith(item);
      }
      const result = node(`<section class="task-section ol-result">
        <h3 class="task-section-title">New result</h3>
        <article class="task-card" data-task="44"><div class="task-line two">
          <span class="task-face"></span><button class="task-body">
          <span class="task-copy"><span class="task-title">Keep what was typed when the page is reloaded</span>
          <small class="task-now">Fang · The address now survives a reload.</small></span>
          </button><span class="thread-new">1</span>
        </div></article></section>`);
      const fang = [...document.querySelectorAll(".history .vrow")].find((row) =>
        row.textContent.includes("The address now"),
      );
      const avatar = fang?.querySelector(".av");
      if (avatar) result.querySelector(".task-face").append(avatar.cloneNode(true));
      ask.after(result);
      if (long) {
        const source = node(parts.task);
        const summary = source.querySelector(".task-summary");
        const subtasks = source.querySelector(".subtask-sec");
        const wait = subtasks.querySelector(".task-waits-on");
        const copy = node('<span class="ol-dependency"></span>');
        wait.before(copy);
        copy.append(wait.parentElement.querySelector(".task-title"), wait);
        const item = expand("Checkout on one page", "Lin · Lead · In progress", face(41), "", 41);
        const brief = node('<div class="ol-brief"></div>');
        if (name === "long-full") brief.append(summary.querySelector(".md"), node(chatLink("Show less")));
        else {
          brief.append(summary.querySelector(".md-block"));
          brief.append(node(chatLink("Read full brief")));
        }
        item.querySelector(".ol-details").append(brief, subtasks, node(parts.record));
        one(".task-card[data-task='41']", list).replaceWith(item);
      }
    }
  }
  for (const el of document.querySelectorAll("[data-scroll]")) el.scrollTop = +el.dataset.scroll;
  if (long) {
    const row = one(".ol-expanded");
    let tab = row.parentElement;
    while (tab && !["auto", "scroll"].includes(getComputedStyle(tab).overflowY)) tab = tab.parentElement;
    if (!tab) throw new Error("Missing scrolling work area");
    // Keep the first visible sibling whole when the brief is collapsed.
    const anchor = name === "long" ? one("[data-section=doing]", tab) : row;
    tab.scrollTop += anchor.getBoundingClientRect().top - tab.getBoundingClientRect().top - 6;
  }
  // Fail the drawing if the source app has moved underneath it.
  const verify = (condition, message) => {
    if (!condition) throw new Error(name + " – " + message);
  };
  const fits = (el) => el && el.scrollWidth <= el.clientWidth + 1;
  const rect = (e) => e.getBoundingClientRect();
  const inView = (e) => e && rect(e).top >= 0 && rect(e).bottom <= innerHeight;
  verify(inView(one(".ol-goal")) && inView(one(".dock-toggle")), "thread controls");
  verify(one(".ol-project").textContent.includes("Members"), "project tools");
  verify(!!one(".tasks-tab") !== (closed || search), "initial panel position");
  if (closed || cart) {
    const selector = closed ? "[data-part=closed]" : ".task-rest";
    verify(one(selector + " .quiet-line[aria-expanded=true]"), "open section arrow");
  }
  if (search) {
    verify(one(".composer-target").textContent === "To Hao", "message target");
    verify(one(".composer-textarea").value.includes("@Hao"), "addressed draft");
  }
  if (cart) {
    verify(one(".ol-expanded").textContent.includes("Updated 1 h ago"), "unknown completion time");
    verify(one(".history").textContent.includes("Help pages next"), "Chen’s report");
  }
  if (closed) {
    verify(!/ago/.test(one(".ol-end").textContent) && !thread(20).querySelector("time"), "two close times");
  }
  if (!cart && !closed && !search) {
    const question = one(".history .decision.open");
    verify(inView(question) && rect(question).bottom < rect(one(".composer")).top, "question covered");
    verify(!one(".tasks-tab .task-answer"), "another answer or retry button");
    verify(fits(one(".ol-result .task-copy")), "clipped hand-in");
    if (asking) verify(one(".ol-details p").textContent.includes("14 days"), "missing evidence");
  }
  const openRow = one(".ol-expanded");
  if (long) {
    const names = [...openRow.querySelectorAll(".subtask-sec .task-title")];
    verify(names.length === 7 && names.every(fits), "subtask name clipped");
    verify(fits(one(".ol-dependency .task-waits-on .clip")), "dependency clipped");
    if (name === "long") verify(inView(openRow), "list does not fit");
  }
  return {
    title: old,
    rowHeight: openRow?.offsetHeight,
    belowFold: openRow && Math.max(0, rect(openRow).bottom - innerHeight),
  };
}
