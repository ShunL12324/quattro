(() => {
  const { $, i, av, tool, btn, toggle, row, seg, sheet, root } = Q;
  const field = (title, value = "") => `<label class="field"><span class="lbl">${title}</span><input class="input" value="${value}"></label>`;
  const engines = [
    ["claude", "Claude Code", "可用"],
    ["codex", "Codex", "可用"],
    ["agy", "Antigravity", "未安装"],
  ];
  const engineSelect = (current = "codex") =>
    `<select class="input" aria-label="引擎" data-engine>${engines.map(([id, name, status]) =>
      `<option value="${id}" ${current === id ? "selected" : ""} ${status !== "可用" ? "disabled" : ""}>${name}${status !== "可用" ? " · " + status : ""}</option>`,
    ).join("")}</select>`;
  function memberSettings(name) {
    const [, , engine, model] = Q.team[name];
    return panel("成员设置",
      row("引擎", engineSelect(engine), "切换会开始新会话"),
      row("模型", `<select aria-label="模型" data-model><option>引擎默认</option><option selected>${model}</option></select>`),
      row("推理强度", '<select aria-label="推理强度" data-effort><option>默认</option><option>低</option><option>中</option><option>高</option></select>'),
      `<div class="spread row-setting"><span class="line">自定义提示${Q.help("自定义提示", "每轮附加到系统提示后。例如，每轮结束时列出改动的文件。")}</span>
       <textarea class="input" rows="2" aria-label="自定义提示"></textarea></div>`,
      row("会话", btn("新会话", "resetSession", "retry", "mini reset-session"), "新会话会清空上下文"),
      name === "lead" ? "" : row("群成员", btn("移出群", "removeMember", "trash", "mini ghost destructive")),
    );
  }
  function modelChanged(profile, engineChanged = false) {
    const key = $("[data-engine]", profile).value;
    const model = $("[data-model]", profile);
    if (engineChanged) {
      const example = Object.values(Q.team).find((person) => person[2] === key);
      model.replaceChildren(new Option("引擎默认"), new Option(example[3]));
    }
    $("[data-effort]", profile).selectedIndex = 0;
  }
  function editRole(button, profile) {
    const label = $("[data-role]", profile);
    const field = $("input", label);
    if (!field) {
      const edit = document.createElement("input");
      edit.className = "input";
      edit.setAttribute("aria-label", "职责");
      edit.value = label.textContent;
      label.replaceChildren(edit);
      edit.focus();
      button.textContent = "保存";
    } else {
      label.textContent = field.value.trim() || "未设置职责";
      button.innerHTML = i("edit", 14) + "编辑职责";
    }
  }
  const footer = (title, action = "confirm") =>
    `<div class="line"><span class="fill"></span>${btn("取消", "dismiss", "", "ghost")}${btn(title + Q.keycap("Enter", true), action, "", "primary", `data-submit aria-keyshortcuts="${Q.modifier}+Enter"`)}</div>`;
  const panel = (title, ...rows) => `<section class="block stack">${title ? `<h3>${title}</h3>` : ""}${rows.join("")}</section>`;
  function languageSelect() {
    const language = navigator.languages?.[0] || navigator.language;
    const resolved = /^zh\b/i.test(language) ? "简体中文" : "English";
    const choices = [["system", "跟随系统 · " + resolved], ["zh-CN", "简体中文"], ["en", "English"]];
    return `<select data-locale aria-label="语言">${choices
      .map(([key, name]) => `<option value="${key}" ${key === Q.prefs.locale ? "selected" : ""}>${name}</option>`)
      .join("")}</select>`;
  }
  const dialogs = {
    settings: (app) => [
      "设置",
      panel("", row("Quattro 0.1.20",
        $(".release-note", app)
          ? btn("更新到 0.1.21", "previewUpdate", "download", "mini", $(".release-note", app).disabled ? "disabled" : "")
          : btn("检查更新", "updates", "retry", "mini"),
      )) +
        panel(
          "外观",
          row("语言", languageSelect()),
          row(
            "主题",
            seg(
              [
                ["graphite", "深色"],
                ["paper", "浅色"],
                ["system", "跟随系统"],
              ],
              Q.prefs.theme,
              "theme",
              "主题",
            ),
          ),
          row(
            `<span class="line">动效${Q.help("动效", "选择「减少」会关闭循环动画和大部分过渡。")}</span>`,
            seg([["full", "完整"], ["reduce", "减少"]], root.dataset.motion, "motion", "动效"),
          ),
        ) +
        panel(
          "连接",
          row("远程控制", btn("管理", "remote", "link", "mini")),
          row("微信与飞书", btn("连接", "channel", "plus", "mini")),
        ) +
        panel(
          "本机引擎",
          ...engines.map(([k, n, status]) =>
            row(
              `<span class="line">${QEngines.engineMark(k, { size: 16 })}${n}</span>`,
              `<small>${status}</small>`,
            ),
          ),
        ),
    ],
    remote: (app) => [
      "远程控制",
      panel(
        "工作室 · Windows",
        row("允许其他电脑连接", toggle("允许连接")),
        row("已授权的设备", btn("生成连接码", "invite", "plus", "mini")),
        row("Shun 的 MacBook", btn("撤销授权", "revoke", "", "mini destructive", Q.tip("上次访问 · 今天 14:21"))),
      ) +
        panel(
          "其他电脑",
          app.hasAttribute("data-forgotten")
            ? "<small>还没有连接其他电脑</small>"
            : row(
                "Shun 的 MacBook",
                `<div class="line">${app.dataset.page === "offline" ? "" : btn("查看群", "remoteGroup", "arrow-right", "mini")}${btn("忘记", "forgetHost", "", "mini ghost")}</div>`,
                app.dataset.page === "offline" ? "离线" : "已连接",
              ),
        ) +
        `<div class="spread">${btn("设置", "settings", "reply", "ghost")}${btn("连接其他电脑", "pair", "link", "primary")}</div>`,
    ],
    palette: () => [
      "搜索",
      `<input class="input" placeholder="群、成员、消息、任务…" aria-label="搜索" role="combobox" aria-expanded="true" data-filter>
      <div class="stack" role="listbox">${[
        ["folder", "Quattro", "群", "chat"],
        ["person", "mira", "成员", "profile"],
        ["tasks", "#104 群资料库支持浏览、编辑和恢复版本", "任务", "task"],
        ["library", "四季布偶.svg", "资料", "libraryDoc"],
        ["dial", "远程控制", "设置", "remote"],
      ]
        .map(
          ([ic, text, kind, act]) =>
            `<button class="line palette-entry" role="option" tabindex="-1" data-act="${act}">${i(ic)}<span class="clip">${text}</span><small class="result-kind">${kind}</small></button>`,
        )
        .join("")}<small hidden>没有匹配的结果</small></div>`,
    ],
    new: () => [
      "新建群",
      `<div class="field">
        <div class="lbl line"><label for="new-dir">工作目录</label>${Q.help("工作目录", "成员在此开始工作。想先看方案，可以告诉负责人「先给方案，等我同意再改」。")}</div>
        <div class="input-row">
          <input id="new-dir" class="input input--mono" placeholder="~/projects/…" required aria-describedby="dir-access" aria-errormessage="dir-error">
          <button class="btn" data-preview-dir title="预览中填入示例目录">${i("folder")}选择</button>
        </div>
        <span class="help line"><span id="dir-access">成员也能读写其他目录</span><span role="alert" class="alert" id="dir-error"></span></span>
      </div>
      <label class="field"><span class="lbl">群名</span><input class="input" data-group-name placeholder="默认取目录名"></label>` +
        panel(`<span class="line">负责人${Q.help("负责人", "负责接收消息、拆分任务和安排成员。可直接使用默认设置。")}</span>`,
          `<div class="field"><span class="lbl line">引擎</span>${engineSelect("claude")}</div>`,
          `<label class="field"><span class="lbl line">模型</span><select class="input" data-lead-model></select></label>`,
          `<div class="field"><span class="lbl line">推理强度${Q.help("推理强度", "越高越仔细，也越慢。不确定就用默认。")}</span>
            <select class="input" data-effort aria-label="推理强度"><option>默认</option><option>低</option><option>中</option><option>高</option></select>
          </div>`,
        ),
      footer("建群"),
    ],
    recruit: () => [
      "添加成员",
      `<div class="field"><span class="lbl">名字</span><div class="input-row">${av("tapir", 28)}<input class="input" aria-label="名字" value="rex"></div></div>
       ${field("职责", "自动化测试")}<div class="field"><span class="lbl">引擎</span>${engineSelect()}</div>
       <label class="field"><span class="lbl">模型</span><select class="input"><option>引擎默认</option><option>GPT-6.3 Astra</option></select></label>`,
      footer("添加"),
    ],
    art: () => ["四季布偶.svg", sheet()],
    stop: () => ["停止本轮工作？", "已经写入的改动会保留。" + footer("停止")],
    deleteGroup: (app) => [
      `删除群「${Q.esc($(".group-head h2", app).textContent)}」？`,
      "成员、消息和看板会一起删除。工作目录里的文件不受影响。" +
        `<div class="line"><span class="fill"></span>${btn("取消", "dismiss", "", "ghost")}${btn("删除", "confirm", "", "destructive")}</div>`,
    ],
    removeMember: (app) => [
      `将 ${$(".profile-in", app).dataset.name} 移出群？`,
      "正在进行的工作会停止，聊天记录会保留。名下任务需要由负责人重新分派。" +
        `<div class="line"><span class="fill"></span>${btn("取消", "dismiss", "", "ghost")}${btn("移出群", "confirm", "", "destructive")}</div>`,
    ],
    docMenu: (app) => ["资料操作", Q.docMenu(app)],
    deleteDoc: () => ["删除这份资料？", "删除后，群内成员将无法再从资料库打开它。",
      `<div class="line"><span class="fill"></span>${btn("取消", "dismiss", "", "ghost")}${btn("删除", "confirm", "", "destructive")}</div>`],
    editDoc: (app) => [
      "编辑资料",
      `<textarea class="input edit-doc">${Q.esc($(".doc-text", app).innerText)}</textarea>`,
      footer("保存"),
    ],
    versions: () => [
      "版本记录",
      row("今天 14:19 · mira", "当前版本") + row("今天 14:17 · iris", btn("恢复", "restore", "retry", "mini")),
    ],
    restore: () => ["恢复这个版本？", "将用选中的内容新增一个版本，原有记录不会丢失。" + footer("恢复")],
    createDoc: () => [
      "新建资料",
      field("文件名", "协作约定.md") +
        field("摘要") +
        '<textarea class="input" aria-label="正文" placeholder="Markdown 正文"></textarea>',
      footer("保存"),
    ],
    invite: () => ["允许其他电脑连接", Q.invite() + btn("返回远程控制", "remote", "reply", "ghost")],
    pair: () => ["连接其他电脑", Q.pairing() + btn("返回远程控制", "remote", "reply", "ghost")],
    log: () => [
      "运行日志",
      `<pre>14:17:06  read   attachments.ts\n14:18:42  test   pnpm test library\n14:19:03  edit   LibraryTab.tsx</pre>`,
    ],
  };
  function bindNewGroup(dialog) {
    const dir = $("#new-dir", dialog);
    const name = $("[data-group-name]", dialog);
    const create = $('[data-act="confirm"]', dialog);
    const model = $("[data-lead-model]", dialog);
    function syncDirectory() {
      create.disabled = !dir.value.trim();
      dir.removeAttribute("aria-invalid");
      $("#dir-error", dialog).textContent = "";
      dir.title = dir.value;
      name.placeholder = dir.value.trim().split(/[\\/]/).filter(Boolean).pop() || "默认取目录名";
    }
    dir.addEventListener("input", syncDirectory);
    dir.addEventListener("blur", (e) => {
      if (create.disabled && e.relatedTarget?.matches("[data-group-name], [data-engine], [data-lead-model], [data-effort]")) {
        dir.setAttribute("aria-invalid", "true");
        $("#dir-error", dialog).textContent = "请选择目录";
      }
    });
    $("[data-preview-dir]", dialog).addEventListener("click", () => {
      dir.value = "C:/Projects/design";
      syncDirectory();
      if (!name.value) name.value = name.placeholder;
      name.focus();
    });
    syncDirectory();
    const resetEffort = () => { $("[data-effort]", dialog).selectedIndex = 0; };
    function models(key) {
      const options = Object.values(Q.team).filter((p) => p[2] === key).map((p) => p[3]);
      model.replaceChildren(...Array.from(new Set(options), (label) => new Option(label)));
    }
    const engine = $("[data-engine]", dialog);
    models(engine.value);
    engine.addEventListener("change", () => {
      models(engine.value);
      resetEffort();
    });
    model.addEventListener("change", resetEffort);
  }
  function bindPalette(dialog) {
    const field = $("[data-filter]", dialog);
    const list = field.nextElementSibling;
    const rows = Q.all(".palette-entry", list);
    list.id = "results-" + ++paletteId;
    field.setAttribute("aria-controls", list.id);
    function pick(row) {
      if (row) field.setAttribute("aria-activedescendant", row.id);
      else field.removeAttribute("aria-activedescendant");
      rows.forEach((item) => item.setAttribute("aria-selected", String(row === item)));
      row?.scrollIntoView({ block: "nearest" });
    }
    rows.forEach((row, i) => {
      row.id = list.id + "-" + i;
      row.addEventListener("pointermove", () => {
        if (row.getAttribute("aria-selected") !== "true") pick(row);
      });
    });
    field.addEventListener("input", () => {
      // Preserve the search field's position in the centered dialog as results shrink.
      list.style.minHeight ||= list.offsetHeight + "px";
      const query = field.value.trim().toLowerCase();
      rows.forEach((row) => (row.hidden = !row.textContent.toLowerCase().includes(query)));
      const first = rows.find((row) => !row.hidden);
      list.lastElementChild.hidden = !!first;
      pick(first);
    });
    field.addEventListener("keydown", (e) => {
      if (e.isComposing || !["ArrowUp", "ArrowDown", "Enter"].includes(e.key)) return;
      const visible = rows.filter((row) => !row.hidden);
      const index = visible.findIndex((row) => row.getAttribute("aria-selected") === "true");
      if (index < 0) return;
      e.preventDefault();
      if (e.key === "Enter") visible[index].click();
      else pick(visible[index + (e.key === "ArrowDown" ? 1 : -1)] || visible[index]);
    });
    pick(rows[0]);
  }
  let paletteId = 0;
  function modal(app, key) {
    const old = $(".shade:not(.leaving) .sheet-dialog", app);
    const start = old?.getBoundingClientRect().height;
    if (!old) app.launcher = document.activeElement;
    Q.all(".shade", app).forEach((s) => s.remove());
    const [title, body, actions = ""] = dialogs[key](app);
    app.insertAdjacentHTML(
      "beforeend",
      `<div class="shade"><div role="dialog" aria-modal="true" aria-label="${title}" class="sheet-dialog" data-dialog="${key}">
      <div class="spread"><h2>${title}</h2>${tool("close", "关闭", "dismiss")}</div><div class="stack">${body}</div>${actions}</div></div>`,
    );
    $(".canvas", app).inert = true;
    $(".rail", app).inert = true;
    $(".chrome", app).inert = true;
    const dialog = $(".sheet-dialog", app);
    if (key === "new") bindNewGroup(dialog);
    if (key === "palette") bindPalette(dialog);
    // Let the platform's scrollbar occupy the dialog padding, keeping the title
    // and fields aligned on both classic and overlay scrollbars.
    const scroller = $(":scope > .stack", dialog);
    scroller.style.setProperty("--scroll-inset", (scroller.offsetWidth - scroller.clientWidth) / 2 + "px");
    if (old) {
      dialog.parentElement.style.animation = dialog.style.animation = "none";
      Q.animate(dialog, [{ height: start + "px" }, { height: dialog.offsetHeight + "px" }], "shift", "flow");
      Q.arrive($("h2", dialog), 12, 0);
    }
    Q.cascade(Q.all(":scope > .stack > *", dialog), 50);
    dialog.tabIndex = -1;
    ($("input,textarea", dialog) || dialog).focus({ preventScroll: true });
  }
  Object.assign(Q, { modal, dialogs, memberSettings, modelChanged, editRole });
})();
