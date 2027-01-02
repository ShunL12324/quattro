/* Timelines run on the actual controls in both the guide and the desktop. */
(() => {
  const { $, all, i, animate, reduced } = Q;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, reduced() ? 0 : ms));
  const finishMotion = () => {
    for (const animation of document.getAnimations()) {
      if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
    }
  };

  function reveal(node, lag = 0) {
    animate(
      node,
      [
        { opacity: 0, translate: "0 4px" },
        { opacity: 1, translate: "none" },
      ],
      "step",
      "ease",
      lag,
    );
  }

  // Measure before and after changing the label. The trailing edge stays fixed.
  function status(button, html, state) {
    const old = button.offsetWidth;
    button.innerHTML = html;
    button.dataset.status = state;
    animate(button, [{ width: old + "px" }, { width: button.offsetWidth + "px" }], "step", "ease");
    reveal($("span", button));
  }
  async function verify(button, loading, result) {
    if (button.dataset.status) return;
    button.setAttribute("aria-disabled", "true");
    status(button, `${i("stage-active", "row")}<span>${loading}</span>`, "busy");
    await delay(830);
    if (!button.isConnected) return;
    status(button, `${i("check", "row")}<span>${result}</span>`, "success");
    Q.iconMotion($("svg", button), true);
  }

  async function respond(button) {
    const card = button.closest(".decision"),
      app = card.closest(".desktop");
    if (card.inert || !card.classList.contains("open")) return;
    const index = Number(card.dataset.request);
    const choice = $("[data-choice][aria-checked=true]", card);
    const reply = $(".decision-reply", card);
    const label = choice ? Q.requests[index].choices[choice.dataset.choice] : reply.value.trim();
    if (!label) return;
    card.setAttribute("aria-busy", "true");
    card.inert = true;
    const { en } = Q.requests[index];
    await verify(button, en ? "Sending" : "正在提交答复", en ? "Answered" : "已答复");
    if (!card.isConnected) return;
    app?.inbox?.answers.set(index, label);
    const start = card.offsetHeight;
    const result = document.createRange().createContextualFragment(Q.answerSummary(index, label)).firstElementChild;
    card.replaceWith(result);
    app?.refreshDecisions?.();
    animate(
      result,
      [
        { height: start + "px", borderRadius: Q.token("decision-radius") },
        { height: result.offsetHeight + "px", borderRadius: Q.token("decision-answered-radius") },
      ],
      "shift",
      "flow",
    );
    reveal($(".decision-done", result));
    Q.iconMotion($("svg", result), true);
  }

  async function storeFile(app, sheet) {
    if (!sheet || sheet.dataset.saving) return;
    sheet.dataset.saving = "true";
    Q.show(app, "library");
    await delay(Q.ms("fade"));
    delete sheet.dataset.saving;
    if (!sheet.isConnected) return;
    const label = $(".library-list .document:has(.doc-preview) .doc-byline", app);
    if (!label) return;
    const original = [...label.childNodes];
    label.setAttribute("role", "status");
    label.innerHTML = i("check", "row") + "已存入";
    Q.iconMotion($("svg", label), true);
    // Leave time to read the confirmation even with motion turned off.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    label.replaceChildren(...original);
    label.removeAttribute("role");
  }

  const latest = {
    ...Q.runs.kai,
    steps: 10,
    tokens: [824, 69572, 0, 3004],
    context: [33724, 258400],
    recent: [...Q.runs.kai.recent.slice(1), ["search", "查看", "restore.log"]],
  };
  // The row says the new step; the counts stay in the member's window.
  function updateRun(host) {
    for (const member of all('.member[data-name="kai"][data-status="live"]', host)) {
      member.liveRun = latest;
      const doing = $(".member-doing", member);
      doing.innerHTML = Q.currentActivity(latest.recent.at(-1), true);
      Q.updateTip($(".member-summary", member), Q.liveHint("kai", latest));
      reveal($(".action", doing));
    }
  }

  // A finite walkthrough, cancellable on the first manual interaction.
  async function story(app) {
    const thread = $(".stream", app);
    let stopped = false;
    const cancel = () => {
      stopped = true;
    };
    for (const event of ["pointerdown", "keydown", "wheel"]) app.addEventListener(event, cancel, { once: true });
    const wait = async (ms) => {
      await delay(ms);
      return !stopped && app.isConnected;
    };
    const append = (html) => {
      thread.insertAdjacentHTML("beforeend", html);
      const row = thread.lastElementChild;
      Q.arrive(row);
      return row;
    };
    if (!(await wait(900))) return;
    await storeFile(app, $(".sheet", thread));
    if (!(await wait(500))) return;
    Q.show(app, "chat");
    append(Q.message("mira", `已存入 ${Q.btn("四季布偶.svg", "libraryDoc", "", "ref")}。两台电脑的校验值一致。`, "14:21"));
    if (!(await wait(1330))) return;
    updateRun(app);
    append(Q.message("kai", "恢复成功，两台电脑都收到了新版本。", "14:25", Q.steps(latest, false)));
    // kai's turn ends: the row leaves the working ones, and one more is at rest
    for (const row of all('.team-list .member[data-name="kai"]', app)) {
      const list = row.closest(".team-list");
      Q.reshape(list, () => {
        row.remove();
        const count = $(":scope > .quiet-line .board-count", list);
        if (count) Q.roll(count, Number(count.textContent) + 1);
        $(":scope > .team-rest", list)?.insertAdjacentHTML("beforeend", Q.resting("kai"));
      });
    }
    if (!(await wait(1180))) return;
    const question = append(Q.message("lead", Q.decision(), "14:28"));
    if (!(await wait(1150))) return;
    $("[data-choice]", question)?.click();
    if (!(await wait(850))) return;
    $("[data-act=answer]", question)?.click();
  }
  Object.assign(Q, { delay, finishMotion, verify, respond, storeFile, updateRun, story });
})();
