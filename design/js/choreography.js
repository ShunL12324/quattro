/* Timelines run on the actual controls in both the guide and the desktop. */
(() => {
  const { $, all, i, esc, animate, reduced, token } = Q;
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
        { opacity: 0, filter: "blur(3px)", translate: "0 4px" },
        { opacity: 1, filter: "blur(0)", translate: "none" },
      ],
      "step",
      "ease",
      lag,
    );
  }

  function streamText(message, start = 0) {
    if (reduced()) return;
    const body = $(".text", message);
    const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
    let lag = start;
    for (const node of [...body.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) {
        const parts = Array.from(segmenter.segment(node.textContent), ({ segment }) => {
          const part = document.createElement("span");
          part.textContent = segment;
          return part;
        });
        node.replaceWith(...parts);
        for (const part of parts) {
          reveal(part, lag);
          lag += parseFloat(token("beat"));
        }
      } else {
        reveal(node, lag);
        lag += 100;
      }
    }
    reveal($(".steps", message), lag);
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
    status(button, `${i("stage-active", 16)}<span>${loading}</span>`, "busy");
    await delay(830);
    if (!button.isConnected) return;
    status(button, `${i("check", 16)}<span>${result}</span>`, "success");
    Q.iconMotion($("svg", button), true);
  }

  async function respond(button) {
    const card = button.closest(".decision"),
      app = card.closest(".desktop");
    if (!card.classList.contains("open")) return;
    const index = Number(card.dataset.request);
    const choice = $("[data-choice][aria-pressed=true]", card);
    const reply = $(".decision-reply", card);
    const label = choice ? Q.requests[index].choices[choice.dataset.choice] : reply.value.trim();
    if (!label) return;
    card.classList.remove("open");
    card.setAttribute("aria-busy", "true");
    card.inert = true;
    await verify(button, "正在提交答复", "已答复");
    await delay(300);
    if (!card.isConnected) return;
    app?.inbox?.answers.set(index, label);
    const start = card.offsetHeight;
    const old = (choice || reply).getBoundingClientRect();
    card.className = "decision answered";
    card.dataset.state = "answered";
    card.removeAttribute("aria-busy");
    card.inert = false;
    card.innerHTML = Q.answerSummary(index, label);
    app?.refreshDecisions?.();
    const dest = $(".line", card);
    const dy = old.top - dest.getBoundingClientRect().top;
    animate(
      card,
      [
        { height: start + "px", borderRadius: "24px" },
        { height: card.offsetHeight + "px", borderRadius: "18px" },
      ],
      "shift",
      "flow",
    );
    animate(
      dest,
      [
        { translate: "0 " + dy + "px", opacity: 0.35 },
        { translate: "none", opacity: 1 },
      ],
      "shift",
      "flow",
    );
    Q.iconMotion($("svg", card), true);
  }

  async function storeFile(app, sheet) {
    if (!sheet || sheet.dataset.saving) return;
    sheet.dataset.saving = "true";
    Q.show(app, "library");
    await delay(225);
    delete sheet.dataset.saving;
    if (!sheet.isConnected) return;
    const target = $(".doc-preview", app);
    if (!target) return;
    const row = target.closest(".document");
    const label = $(".meta", row);
    const original = label.innerHTML;
    label.setAttribute("role", "status");
    label.innerHTML = i("check", 16) + "已存入";
    Q.iconMotion($("svg", label), true);
    await delay(1500);
    label.innerHTML = original;
  }

  const latest = {
    ...Q.runs.kai,
    steps: 10,
    tokens: [824, 69572, 0, 3004],
    context: [33724, 258400],
    recent: [...Q.runs.kai.recent.slice(1), ["search", "查看", "restore.log"]],
  };
  function updateRun(host) {
    const total = Q.tokenSum(latest.tokens);
    for (const step of all('[data-name="kai"] [data-steps]', host)) Q.roll(step, latest.steps);
    for (const count of all('[data-name="kai"] .metrics>span:nth-child(2) b, [data-name="kai"] [data-tokens]', host)) {
      Q.roll(count, Q.amount(total));
      count.setAttribute("aria-label", total.toLocaleString("en-US") + " tokens");
    }
    // Keep the rolling digits, keyboard focus and open controls mounted during this update.
    for (const member of all('.member[data-name="kai"][data-status="live"]', host)) {
      const next = document.createElement("template");
      member.liveRun = latest;
      next.innerHTML = Q.progress(latest) + Q.memberModel("kai", latest.context, true);
      for (const part of [".progress-now .action", ".recent", ".member-model"]) {
        $(part, member).innerHTML = $(part, next.content).innerHTML;
      }
      Q.updateTip($(".member-model", member), $(".member-model", next.content).getAttribute("aria-description"));
      const action = $(".progress-now .action", member);
      Q.updateTip(action, $(".progress-now .action", next.content).getAttribute("aria-description"));
      Q.updateTip($(".progress-now .run-counts", member), Q.countHint(latest));
      Q.updateTip($(".member-summary", member), Q.liveHint("kai", latest));
      if (member.classList.contains("open")) Q.fitMember(member);
      reveal(action);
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
      animate(
        row,
        [
          { height: "0px", opacity: 0 },
          { height: row.offsetHeight + "px", opacity: 1 },
        ],
        "shift",
        "flow",
      );
      return row;
    };
    if (!(await wait(900))) return;
    await storeFile(app, $(".sheet", thread));
    if (!(await wait(500))) return;
    Q.show(app, "chat");
    streamText(
      append(
        Q.message(
          "mira",
          `已存入 ${Q.btn("四季布偶.svg", "libraryDoc", "", "ref")}。两台电脑的校验值一致。`,
          "14:21",
        ),
      ),
    );
    if (!(await wait(1330))) return;
    updateRun(app);
    streamText(append(Q.message("kai", "恢复成功，两台电脑都收到了新版本。", "14:25", Q.steps(latest, false))));
    // kai's turn ends: its row goes back to one line (name and role)
    for (const row of all('.team-list .member[data-name="kai"]', app)) {
      Q.reshape(row, () => {
        const next = document.createElement("template");
        next.innerHTML = Q.member("kai", "idle");
        const idle = next.content.firstElementChild;
        row.className = idle.className;
        row.dataset.status = idle.dataset.status;
        row.replaceChildren(...idle.childNodes);
      });
    }
    if (!(await wait(1180))) return;
    const finish = $(".subtasks [data-act=complete]", app);
    if (finish) await Q.complete(finish);
    if (!(await wait(920))) return;
    const question = append(Q.message("lead", Q.decision(), "14:28"));
    if (!(await wait(1150))) return;
    $("[data-choice]", question)?.click();
    if (!(await wait(850))) return;
    $("[data-act=answer]", question)?.click();
  }
  Object.assign(Q, { delay, finishMotion, streamText, verify, respond, storeFile, updateRun, story });
})();
