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
    const sources = all(".ref", body);
    const by = $(".by", message);
    const stack = document.createElement("span");
    if (by && sources.length > 1) {
      stack.className = "source-stack";
      stack.setAttribute("aria-hidden", "true");
      by.insertBefore(stack, $("time", by));
      for (const source of sources) {
        const chip = document.createElement("span");
        chip.append($("svg", source).cloneNode(true));
        stack.append(chip);
      }
    }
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
        if (node.matches(".ref")) {
          const source = stack.children[sources.indexOf(node)];
          const avatar = (source || $(".av", message))?.getBoundingClientRect();
          const target = $("svg", node);
          const rect = target?.getBoundingClientRect();
          if (rect && avatar) {
            const dx = avatar.x + avatar.width / 2 - rect.x - rect.width / 2;
            const dy = avatar.y + avatar.height / 2 - rect.y - rect.height / 2;
            if (source) {
              const flight = animate(
                source,
                [{ translate: "none" }, { translate: `${-dx}px ${-dy}px`, opacity: 0, scale: ".68" }],
                "shift",
                "flow",
                Math.max(0, lag - 195),
              );
              flight.onfinish = () => {
                source.style.visibility = "hidden";
                if (node === sources.at(-1)) stack.remove();
              };
            }
            animate(
              target,
              [
                { translate: `${dx * 0.3}px ${dy * 0.3}px`, scale: ".7" },
                { translate: "none", scale: "1" },
              ],
              "shift",
              "flow",
              Math.max(0, lag - 90),
            );
          }
          animate(
            node,
            [
              { translate: "-14px 7px", scale: ".83" },
              { translate: "none", scale: "1" },
            ],
            "shift",
            "settle",
            lag,
          );
        }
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

  async function respond(node, label) {
    const card = node.closest(".decision"),
      app = card.closest(".desktop");
    if (!card.classList.contains("open")) return;
    card.classList.remove("open");
    card.setAttribute("aria-busy", "true");
    card.inert = true;
    const button = $("[data-act=answer]", card);
    if (node === button) {
      await verify(button, "正在提交答复", "已答复");
      await delay(300);
    }
    if (!card.isConnected) return;
    const index = Number(card.dataset.request);
    app?.inbox?.answers.set(index, label);
    const start = card.offsetHeight,
      chosen = $("[aria-pressed=true]", card);
    const old = chosen?.getBoundingClientRect();
    card.className = "decision answered";
    card.dataset.state = "answered";
    card.removeAttribute("aria-busy");
    card.inert = false;
    card.innerHTML = Q.answerSummary(index, label);
    app?.refreshDecisions?.();
    const dest = $(".line", card);
    const dy = old ? old.top - dest.getBoundingClientRect().top : 0;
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

  function carry(source, target) {
    if (!source || !target || reduced()) return;
    const start = source.getBoundingClientRect(),
      goal = target.getBoundingClientRect();
    const x = goal.x + goal.width / 2 - start.x - start.width / 2;
    const y = goal.y + goal.height / 2 - start.y - start.height / 2;
    const thumb = source.cloneNode(true);
    thumb.className = "parcel";
    thumb.setAttribute("aria-hidden", "true");
    thumb.style.cssText = `left:${start.x}px;top:${start.y}px;width:${start.width}px;height:${start.height}px`;
    document.body.append(thumb);
    const a = animate(
      thumb,
      [
        { transform: "none" },
        { transform: `translate(${x * 0.28}px,${y * 0.32 - 42}px) scale(.62) rotate(-4deg)`, offset: 0.44 },
        { transform: `translate(${x}px,${y}px) scale(${goal.width / start.width})` },
      ],
      520,
      "flow",
    );
    a.onfinish = a.oncancel = () => thumb.remove();
    animate(
      target,
      [
        { opacity: 0, scale: ".6" },
        { opacity: 1, scale: "1" },
      ],
      "step",
      "settle",
      490,
    );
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
    carry($(".cast", sheet), target);
    await delay(510);
    if (!target.isConnected) return;
    const row = target.closest(".document");
    animate(row, [{ background: token("surface-press") }, { background: "transparent" }], "shift");
    const label = $(".meta", row);
    label.classList.add("ok");
    label.innerHTML = i("check", 16) + "已存入群资料";
    Q.iconMotion($("svg", label), true);
  }

  const latest = {
    ...Q.runs.kai,
    steps: 10,
    tokens: [824, 69572, 0, 3004],
    recent: [...Q.runs.kai.recent.slice(1), ["search", "查看", "restore.log"]],
  };
  function updateRun(host) {
    for (const step of all('[data-name="kai"] [data-steps]', host)) Q.roll(step, 10);
    for (const step of all('[data-name="kai"] .metrics>span:nth-child(2) b', host)) Q.roll(step, "73.4k");
    const action = $('[data-name="kai"] .member-summary .action', host);
    if (action) {
      const member = action.closest(".member");
      const details = $(".run-stats", member)?.getAttribute("aria-expanded") === "true";
      $(".progress", member).outerHTML = Q.progress("kai", latest, details);
      action.outerHTML = Q.currentActivity(latest.recent.at(-1));
      if (member.classList.contains("open")) Q.fitMember(member);
      reveal($('[data-name="kai"] .member-summary .action', host));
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
          `已存入 ${Q.btn("四季布偶.svg", "libraryDoc", "library", "ref")}。两台电脑的校验值一致。`,
          "14:21",
        ),
      ),
    );
    if (!(await wait(1330))) return;
    updateRun(app);
    streamText(append(Q.message("kai", "恢复成功，两台电脑都收到了新版本。", "14:25", Q.steps(latest, false))));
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
  Object.assign(Q, { delay, finishMotion, streamText, verify, respond, carry, storeFile, updateRun, story });
})();
