/* Local examples of pairing, copy feedback and transfer progress. */
(() => {
  const { $, all, i, tool, btn, arrive, animate, delay, roll, reduced } = Q;
  const code = "J8K2M5Q9R7VX";
  const formatted = code.match(/.{4}/g).join(" ");
  function pairing() {
    return `<section class="pairing stack">
    <div class="spread"><b>输入连接码</b><small>设计预览 · 不会连接设备</small></div>
    <label class="code-entry"><input aria-label="12 位连接码" autocapitalize="characters" autocomplete="off" spellcheck="false" />
     <span class="cells" aria-hidden="true">${[...code].map((_, i) => `<span class="cell ${i ? "" : "current"}"></span>`).join("")}</span>
    </label>
    <div class="spread wrap"><span class="code-state line" role="status">输入另一台电脑的连接码</span>
    ${btn("填入示例", "fillCode", "", "mini")}</div>
   </section>`;
  }
  function fill(input, value) {
    const host = input.closest(".pairing");
    const next = value
      .replace(/[^a-z0-9]/gi, "")
      .toUpperCase()
      .slice(0, 12);
    input.value = next;
    const cells = all(".cell", host);
    const before = $(".current", host);
    const cursor = cells[Math.min(next.length, 11)];
    const prev = before?.getBoundingClientRect();
    for (const [j, cell] of cells.entries()) {
      cell.classList.toggle("current", cursor === cell);
      if (cell.textContent === (next[j] || "")) continue;
      cell.textContent = next[j] || "";
      if (next[j])
        animate(
          cell,
          [
            { scale: ".86", opacity: 0.4 },
            { scale: "1", opacity: 1 },
          ],
          "step",
          "ease",
          j * 6,
        );
    }
    if (prev && cursor !== before) {
      const dx = prev.x - cursor.getBoundingClientRect().x;
      const run = animate(cursor, [{ translate: dx + "px 0" }, { translate: "none" }], "step", "ease");
      if (run) run.effect.pseudoElement = "::after";
    }
    if (next.length === 12) check(host, input, next);
  }
  async function check(host, input, next) {
    if (input.readOnly) return;
    const state = $(".code-state", host);
    const button = $("[data-act=fillCode]", host);
    input.readOnly = button.disabled = true;
    host.dataset.result = "checking";
    state.textContent = "正在验证连接码";
    await delay(820);
    if (!host.isConnected) return;
    const cells = all(".cell", host);
    if (next !== code) {
      host.dataset.result = "error";
      state.innerHTML = i("warning") + "连接码无效，再试一次";
      const count = (host.failures || 0) + 1;
      host.failures = count;
      state.insertAdjacentHTML("beforeend", `<span>${count - 1}</span> 次尝试`);
      roll($("span", state), count);
      animate(
        $(".cells", host),
        [0, -6, 5, -3, 2, 0].map((x) => ({ translate: x + "px 0" })),
        370,
        "flow",
      );
      await delay(540);
      cells
        .slice()
        .reverse()
        .forEach((cell, j) => {
          const run = animate(cell, [{ opacity: 1 }, { opacity: 0, translate: "0 5px" }], 120, "ease", j * 19);
          if (run)
            run.onfinish = () => {
              if (input.readOnly) cell.textContent = "";
            };
        });
      await delay(340);
      delete host.dataset.result;
      input.readOnly = button.disabled = false;
      fill(input, "");
      input.focus({ preventScroll: true });
      return;
    }
    host.dataset.result = "success";
    const track = $(".cells", host);
    const center = track.getBoundingClientRect().x + track.offsetWidth / 2;
    cells.forEach((cell, j) => {
      const r = cell.getBoundingClientRect();
      const dx = center - r.x - r.width / 2 + (j - 5.5) * 12;
      const radius = j === 0 ? "20px 0 0 20px" : j === 11 ? "0 20px 20px 0" : "0";
      const end = {
        translate: dx + "px 0",
        color: "transparent",
        background: Q.token("ok"),
        borderRadius: radius,
        scale: 13 / r.width + " .84",
        opacity: 1,
      };
      animate(
        cell,
        [
          { translate: "none", opacity: 1 },
          { color: "transparent", offset: 0.24 },
          { ...end, offset: 0.82 },
          { ...end, opacity: 0 },
        ],
        560,
        "flow",
      );
    });
    const pill = document.createElement("span");
    pill.className = "joined-code line";
    pill.innerHTML = i("check", "control") + "连接码已验证";
    track.append(pill);
    animate(pill, [{ opacity: 0 }, { opacity: 1 }], "fade", "ease", 325);
    await delay(540);
    if (!host.isConnected) return;
    const origin = pill.getBoundingClientRect();
    Q.morph(host, () => {
      host.innerHTML = `<div class="pair-result stack" role="status"><span class="line">${i("check", "control")}连接码已验证</span><h2>等待另一台电脑允许连接</h2><small>设计预览 · 未发送请求</small></div>`;
    });
    const success = $(".pair-result > span", host);
    const distance = origin.y - success.getBoundingClientRect().y;
    animate(success, [{ translate: "0 " + distance + "px" }, { translate: "none" }], "shift", "flow");
    Q.cascade(all(".pair-result > :not(span)", host), 145);
    Q.iconMotion($("svg", host), true);
  }
  async function copyValue(b, value, origin) {
    if (b.dataset.copied) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      Q.failure(b.closest(".desktop"), "无法复制，请手动选择文字");
      return;
    }
    if (!b.isConnected) return;
    b.dataset.copied = "true";
    const original = b.innerHTML;
    b.innerHTML = i("check", "row") + (b.classList.contains("btn") ? "已复制" : "");
    Q.iconMotion($("svg", b), true);
    if (origin)
      animate(origin, [{ backgroundColor: Q.token("surface-press") }, { backgroundColor: "transparent" }], 840);
    await delay(1250);
    if (!b.isConnected) return;
    delete b.dataset.copied;
    b.innerHTML = original;
  }
  function invite() {
    return `<div class="invite stack">
    <small>示例连接码 · 仅用于预览</small>
    <div class="line"><code class="fill">${formatted}</code>${btn("复制", "copyCode", "copy", "mini")}${btn("完成", "maskCode", "", "mini primary")}</div></div>`;
  }
  function mask(host) {
    const value = $("code", host);
    const visible = host.classList.toggle("masked");
    const control = $("[data-act=maskCode]", host);
    value.textContent = visible ? "J8K2 •••• R7VX" : formatted;
    control.textContent = visible ? "显示" : "完成";
    arrive(value, 0, 0);
  }
  // The image and its monochrome underlay use exactly the same geometry.
  async function transfer(b) {
    if (b.dataset.status) return;
    const host = b.closest(".detail");
    const cast = $(".sheet-preview", host);
    const layer = cast.cloneNode(true);
    layer.classList.add("loading-art");
    layer.setAttribute("aria-hidden", "true");
    cast.append(layer);
    b.dataset.status = "busy";
    b.innerHTML = `${i("stage-active")}<span>下载中</span> <b>0%</b>`;
    b.setAttribute("aria-disabled", "true");
    const progress = animate(layer, [{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(0 0 0 100%)" }], 1460, "flow");
    const line = document.createElement("span");
    line.className = "meter";
    cast.append(line);
    animate(line, [{ scale: "0 1" }, { scale: "1 1" }], 1460, "flow");
    if (progress) {
      while (b.isConnected && progress.playState !== "finished" && !reduced()) {
        $("b", b).textContent = Math.round(100 * progress.effect.getComputedTiming().progress) + "%";
        await new Promise(requestAnimationFrame);
      }
    }
    layer.remove();
    line.remove();
    if (!b.isConnected) return;
    b.innerHTML = i("check") + "下载完成 · 预览";
    b.dataset.status = "success";
    Q.iconMotion($("svg", b), true);
  }
  function devicePicker() {
    return `<section class="devices"><div class="device-main spread">
    ${i("link", "control")}<span class="fill">办公室 Mac mini<br><small>暂时离线</small></span>
    ${btn("重试", "reconnect", "retry", "mini")}</div></section>`;
  }
  async function reconnect(b) {
    const host = b.closest(".devices");
    if (b.dataset.status) return;
    b.dataset.status = "busy";
    b.innerHTML = i("stage-active") + "<span>连接中</span>";
    await delay(890);
    if (!host.isConnected) return;
    Q.morph(host, () => {
      b.innerHTML = "切换电脑";
      delete b.dataset.status;
      b.dataset.act = "devices";
      $("small", host).innerHTML = '<span class="alert">未连接，请检查对方是否在线</span>';
    });
    arrive($("small", host), -8, 0);
  }
  function devices(host) {
    Q.morph(host, () => {
      host.innerHTML = `<div class="device-grid">
      <button class="stack" data-act="pickDevice" data-id="office">${i("link", "control")}办公室 Mac mini<small>暂时离线</small></button>
      <button class="stack" data-act="pickDevice" data-id="studio">${i("link", "control")}工作室的 MacBook<small>已连接</small></button>
     </div>`;
    });
    Q.cascade(all("button", host));
  }
  function pickDevice(b) {
    const host = b.closest(".devices");
    const dx = b.getBoundingClientRect().left - host.getBoundingClientRect().left;
    Q.morph(host, () => {
      if (b.dataset.id === "office") {
        host.innerHTML = devicePicker();
        host.replaceChildren(...host.firstElementChild.childNodes);
      } else
        host.innerHTML = `<div class="device-main spread">${i("link", "control")}<span class="fill">工作室的 MacBook<br><small>已连接 · 2 个项目</small></span>${btn("查看项目", "remoteGroup", "arrow-right", "mini")}</div>`;
    });
    animate(
      $(".device-main", host),
      [
        { transform: `translateX(${dx}px) scaleX(.5)`, transformOrigin: "left", opacity: 0.2 },
        { transform: "none", transformOrigin: "left", opacity: 1 },
      ],
      "shift",
      "ease",
    );
  }
  document.addEventListener("input", (e) => {
    if (e.target.matches(".code-entry input")) fill(e.target, e.target.value);
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const host = b.closest(".pairing");
    switch (b.dataset.act) {
      case "reconnect":
        reconnect(b);
        break;
      case "devices":
        devices(b.closest(".devices"));
        break;
      case "pickDevice":
        pickDevice(b);
        break;
      case "fillCode": {
        const input = $("input", host);
        input.focus({ preventScroll: true });
        fill(input, code);
        break;
      }
      case "copyCode":
        copyValue(b, formatted, $("code", b.parentElement));
        break;
      case "maskCode":
        mask(b.closest(".invite"));
        break;
      case "copy": {
        const text = $(".text", b.closest(".message"));
        // Let the menu handler close the list and return focus to its trigger.
        return copyValue(b.closest(".action-pop")?.previousElementSibling || b, text.innerText, text);
      }
      case "copySample": {
        // the lines as a diff reads: each with its mark
        const lines = $(".diff-lines", b.closest(".diff-reader"));
        const text = all(".diff-line", lines).map((l) => $("i", l).textContent + $("pre", l).textContent).join("\n");
        copyValue(b.closest(".action-pop")?.previousElementSibling || b, text, lines);
        break;
      }
      case "download":
        transfer(b);
        break;
      default:
        return;
    }
    e.stopImmediatePropagation();
  });
  Object.assign(Q, { pairing, invite, fill, devicePicker });
})();
