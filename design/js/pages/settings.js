// Page E · settings for this group (shown in the macOS window)
(() => {
  const ENGINES = [["claude", "Claude Code"], ["codex", "Codex"], ["agy", "Antigravity"]];
  const EFFORT_CN = { minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高" };
  // Shape mirrors what each CLI reports (claude list_models, codex app-server model/list,
  // agy acp session configOptions): id, label, description, default flag, efforts.
  const MODELS = {
    claude: { source: "claude · list_models", items: [
      { id: "fable", label: "Fable 5.2", desc: "最强，适合难题；较慢", efforts: ["low", "medium", "high", "xhigh", "max"], effort: "high" },
      { id: "opus", label: "Opus 5.5", desc: "复杂任务与长上下文", efforts: ["low", "medium", "high", "xhigh", "max"], effort: "high" },
      { id: "sonnet", label: "Sonnet 5.5", desc: "均衡，日常首选", isDefault: true, efforts: ["low", "medium", "high", "xhigh", "max"], effort: "high" },
      { id: "haiku", label: "Haiku 5.5", desc: "最快，适合简单的活", efforts: ["low", "medium", "high"], effort: "medium" },
    ] },
    codex: { source: "codex · model/list", items: [
      { id: "gpt-6.2-sol", label: "gpt-6.2-sol", desc: "旗舰", isDefault: true, efforts: ["minimal", "low", "medium", "high", "xhigh"], effort: "medium" },
      { id: "gpt-6.2-astra", label: "gpt-6.2-astra", desc: "擅长设计与审美", efforts: ["low", "medium", "high", "xhigh"], effort: "high" },
      { id: "gpt-6.2-terra", label: "gpt-6.2-terra", desc: "均衡", efforts: ["low", "medium", "high"], effort: "medium" },
      { id: "gpt-6.2-luna", label: "gpt-6.2-luna", desc: "轻快", efforts: ["minimal", "low", "medium"], effort: "low" },
    ] },
    agy: { source: "agy · acp 会话选项", items: [
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon", desc: "旗舰", isDefault: true, efforts: ["low", "medium", "high"], effort: "high" },
      { id: "gemini-4-flash", label: "Gemini 4 Flash", desc: "快", efforts: ["low", "medium", "high"], effort: "medium" },
    ] },
  };
  const items = (eng) => MODELS[eng].items.map((m) => ({ ...m, tag: m.isDefault ? "默认" : "" }));
  const defaultModel = (eng) => MODELS[eng].items.find((m) => m.isDefault) || MODELS[eng].items[0];

  Q.pages.settings = (host) => {
    const { I, E } = Q;
    const row = (k, d, v, top = false) => `<div class="set-row" ${top ? 'style="align-items:start"' : ""}><div><div class="k">${k}</div>${d ? `<div class="d">${d}</div>` : ""}</div><div class="v">${v}</div></div>`;
    host.innerHTML = Q.win(`<div class="shell">${Q.rail("quattro", "mac")}<section class="canvas canvas--page"><div class="page">
      <nav class="subnav"><span class="label">应用</span><a>${I("dial", 16)}通用</a><a>${I("theme", 16)}外观</a><a>${I("bell", 16)}通知</a><a>${I("terminal", 16)}引擎</a><span class="label" style="margin-top:12px">本群 · quattro</span><a class="on">${I("chat", 16)}群设置</a><a>${I("baton", 16)}负责人</a></nav>
      <div class="page-body"><div class="page-title"><h2>群设置</h2></div>
        <div class="set-group">
          ${row("群名", "", `<input class="input" value="quattro" />`)}
          ${row("主要工作目录", "成员默认在这里开始；不是硬限制", `<div class="input-row"><input class="input input--mono" value="~/orca/projects/quattro" /><button class="btn btn--icon">${I("folder", 16)}</button></div>`)}
          ${row("成员间接力上限", "你不发言时，成员最多互相唤醒多少次", `<input class="input input--num" value="30" />`)}
          ${row("完成时通知", "", `<button class="switch" data-switch="1"><span class="knob"></span></button>`)}
        </div>
        <div class="set-group"><div class="set-group-title"><span class="label">负责人</span></div>
          ${row("引擎", "切换会开始新会话", `<div class="seg" data-seg id="setEngine"><span class="thumb"></span>${ENGINES.map(([id, n], i) => `<button class="${i === 0 ? "on" : ""}" data-e="${id}">${E(id, { mode: i === 0 ? "color" : "mono" })}${n}</button>`).join("")}</div>`)}
          ${row("模型", "列表由引擎自己报告", `<div id="setModel"></div>`)}
          ${row("推理强度", "越高越慢，也越仔细", `<div id="setEffort" style="width:100%"></div>`)}
          ${row("自定义提示", "每一轮都附加到负责人的系统提示后面", `<textarea class="textarea">合并前必须跑完 cargo test 和 pnpm build。\n前端任务优先交给 fe。</textarea>`, true)}
        </div></div></div></section></div>`, { platform: "mac", group: { name: "设置", mark: "⚙" } });
  };

  /** Engine → model list → effort options, all live. */
  Q.pages.settingsWire = () => {
    const { $, $$, E, I, animate, SPRING, wait } = Q;
    let eng = "claude";
    const foot = (e) => `<span>${E(e, { size: 12 })}来自 ${MODELS[e].source}</span><span class="grow"></span><button class="icon-btn icon-btn--sm select-refresh" title="重新读取">${I("retry", 14)}</button>`;
    const paintEffort = (model, value = model.effort) => {
      const host = $("#setEffort");
      host.innerHTML = `<div class="seg seg--fill" data-seg><span class="thumb"></span>${model.efforts.map((v) => `<button class="${v === value ? "on" : ""}">${EFFORT_CN[v]}</button>`).join("")}</div>`;
      Q.initSeg($(".seg", host));
    };
    const model = Q.select($("#setModel"), {
      items: items(eng), value: defaultModel(eng).id, foot: foot(eng),
      onChange: (id) => paintEffort(MODELS[eng].items.find((m) => m.id === id)),
    });
    paintEffort(defaultModel(eng));
    // refresh in the list footer: re-read from the engine (spinner while it runs)
    $("#setModel").addEventListener("mousedown", async (e) => {
      if (!e.target.closest(".select-refresh")) return;
      e.preventDefault(); model.loading(true); await wait(700); model.loading(false);
    });
    // switching engine: the list is re-read from that engine, then the default is picked
    $$("#setEngine button").forEach((b) => b.addEventListener("click", async () => {
      if (b.dataset.e === eng) return;
      eng = b.dataset.e;
      $$("#setEngine button").forEach((x) => (x.firstElementChild.outerHTML = E(x.dataset.e, { mode: x === b ? "color" : "mono" })));
      model.loading(true);
      await wait(260);
      model.loading(false);
      model.set(items(eng), defaultModel(eng).id, foot(eng));
      animate($("#setModel .select-value"), { opacity: [0, 1], x: [-4, 0] }, SPRING.snappy);
      paintEffort(defaultModel(eng));
    }));
  };
})();
