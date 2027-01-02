(() => {
  const { $, i, tool, btn, av, team, runs, usage, metrics, sheet } = Q;
  const row = (title, value, help = "") =>
    `<div class="row-setting spread"><div class="fill">${title}${help ? `<br><small>${help}</small>` : ""}</div>${value}</div>`;
  const file = (name, icon = "file", action = "preview", meta = "", hint = "") =>
    `<button class="line file" data-id="${name}" data-act="${action}" ${hint ? Q.tip(hint) : ""}>${i(icon)}<span class="clip fill">${name}</span>${meta ? `<small>${meta}</small>` : ""}</button>`;
  const back = (title) => btn(title, "back", "back", "mini ghost back");
  // who changed a document and when (and its size in the reader), with the member's portrait
  const byline = ({ by, time }, extra = "") =>
    `<span class="doc-byline line">${by && team[by] ? av(by, 16) : ""}<span class="clip">${Q.esc([by, time, extra].filter(Boolean).join(" · "))}</span></span>`;
  // a row: the name, its summary on one line, then who changed it and when (「银雕」)
  function doc(item) {
    const { id, path, info } = item;
    const name = Q.esc(Q.basename(path));
    const hint = [path, info].filter(Boolean).join("\n");
    return `<button class="document" data-id="${Q.esc(id)}" data-act="libraryDoc" ${Q.tip(hint)}>
      ${id.endsWith(".svg") ? `<span class="doc-preview">${av("fox", 20)}</span>` : i(id.endsWith(".md") ? "book" : "file")}
      <b class="doc-title clip">${name}</b>${info ? `<span class="doc-summary clip">${Q.esc(info)}</span>` : ""}${byline(item)}</button>`;
  }
  function listing({ docs } = Q.library()) {
    const items = docs.filter((d) => d.path);
    const add = () => btn("新建", "createDoc", "plus", "mini") + btn("添加文件", "upload", "attach", "mini ghost");
    if (!items.length) return Q.paneState("还没有知识条目", "empty", "", `<div class="line wrap">${add()}</div>`);
    const groups = new Map();
    for (const item of items) {
      const dir = Q.parentFolder(item.path);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(item);
    }
    const folders = [...groups.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, "zh-CN"));
    return `<div class="library-list listing stack" role="group" aria-label="共 ${items.length} 份资料">
      <div class="library-actions line">
        ${btn("新建", "createDoc", "plus", "mini ghost", `title="新建资料 · 共 ${items.length} 份"`)}<span class="fill"></span>
        ${btn("整理", "organize", "", "mini ghost")}${Q.actions("资料操作", [["添加文件", "upload", "attach", "A"]])}
      </div>
      <label class="library-filter line">${i("search", "inline")}<input class="fill" placeholder="筛选资料" aria-label="筛选资料"></label>
      ${folders.map((dir) => {
        const rows = groups.get(dir);
        const label = Q.esc(dir.slice(0, -1));
        return `<details open class="library-folder">
          <summary class="line" title="${label}">${i("folder")}<span class="clip">${label}</span>${Q.tally(rows.length)}
          <span class="fill"></span>${i("chevron-right", "inline")}</summary>
          <div class="stack listing">${rows.map(doc).join("")}</div></details>`;
      }).join("")}
      ${(groups.get("") || []).map(doc).join("")}</div>`;
  }
  const articles = {
    "协作约定.md": [
      "协作约定",
      "每张任务卡指定一位负责人。开发前写清目标和验收方式，完成时附上检查结果。",
      "发布前在本机和远程电脑各打开一次附件。",
    ],
    "尺寸说明.md": [
      "头像尺寸",
      "对话用 36 px，成员行用 28 px，任务卡用 19 px。",
      "小尺寸隐藏针脚，保留眼睛、耳朵和外轮廓。",
    ],
    "桌面端 0.1.19.md": [
      "桌面端 0.1.19",
      "远端文件可以下载到当前电脑。",
      "知识库支持按文件夹浏览、编辑和恢复旧版本。",
    ],
  };
  const files = {
    "design.html": "<title>Quattro · 设计系统</title>",
    "Cargo.toml": '[workspace]\nmembers = ["crates/quattro"]',
    "README.md": "# Quattro\n\n在一个项目里和你的团队一起工作。",
  };
  function fileSource(text) {
    const lines = text.replace(/\n$/, "").split("\n");
    const rows = lines.map((line) => `<span class="file-line">${Q.esc(line)}\n</span>`).join("");
    return `<div class="file-source"><pre class="file-text" style="--digits:${String(lines.length).length}">${rows}</pre></div>`;
  }
  const changes = {
    "library.css": [".document { padding: 8px }", ".document { padding: 12px }"],
    "zh-CN.json": ["", '"restore": "恢复旧版本"'],
    支持浏览知识库: ["", "LibraryTab.tsx · library.css"],
    添加版本记录: ["", "store.rs · api.rs"],
  };
  function article(id = "四季布偶.svg", { docs } = Q.library()) {
    const item = docs.find((d) => d.id === id);
    if (!item?.path) return `<div class="stack detail">${back("资料")}<p>这份资料已移除。</p></div>`;
    const text = articles[id];
    // 版本记录 unfolds in place under the byline: the current version, then the earlier ones
    const versions = `<div class="doc-versions stack" hidden>
      <div class="doc-version line">${byline(item, item.size)}<small class="doc-current">当前</small></div>
      ${["昨天 17:15 · 1.2 KB", "12月12日 · 980 B"].map((v) => `<div class="doc-version line"><span class="fill clip">${v}</span>${btn("恢复", "restore", "retry", "mini ghost")}</div>`).join("")}
    </div>`;
    return `<div class="detail doc-reader stack" data-doc="${Q.esc(id)}">
      <div class="doc-actions line">${back("资料")}<span class="fill"></span>
        ${text ? btn("编辑", "editDoc", "edit", "mini ghost") : btn("打开", "art", "external", "mini ghost")}
        ${btn("版本记录", "docVersions", "history", "mini ghost", 'aria-expanded="false"')}
        ${Q.actions("文档操作", [
          ...(text ? [["打开", "external", "external", "O"]] : []),
          ["改名、移动或删除", "docMenu", "more", "M"],
        ])}</div>
      <div class="doc-source stack"><h2>${Q.esc(item.path)}</h2>${byline(item, item.size)}</div>${versions}
      ${text ? `<div class="doc-text stack"><h3>${text[0]}</h3><p>${text[1]}</p><p>${text[2]}</p></div>` : sheet()}
    </div>`;
  }
  function groupSettings() {
    return `<div class="stack listing group-settings">
      <div class="stack">
        <label class="field"><span class="lbl">项目名</span><input class="input" name="name" required></label>
        <div class="field">
          <span class="lbl line">工作目录${Q.help("工作目录", "成员在此开始工作，也能读写本机其他目录。")}</span>
          <input class="input directory" name="cwd" aria-label="工作目录" required spellcheck="false">
          <small class="help" hidden>请在项目所在的电脑上修改。</small>
        </div>
        <div class="field">
          <span class="lbl line">接力上限${Q.help("接力上限", "你不在时，成员之间可连续唤醒的次数。达到上限就停下等你。")}</span>
          <input class="input" inputmode="numeric" aria-label="接力上限" name="budget" aria-errormessage="budget-error">
          <span role="alert" id="budget-error" class="alert"></span>
        </div>
        <div class="field" data-local>
          <span class="lbl line">消息通道${Q.help("消息通道", "负责人可推送消息到你的手机。你在手机上的回复会进这个项目。")}</span>
          ${Q.choice("消息通道", [
            { id: "", name: "不接入" },
            { id: "wechat", name: "微信" },
            { id: "feishu", name: "飞书", tag: "未登录", note: true },
          ], "", 'name="channel"')}
        </div>
        <div class="line" data-local><span class="fill"></span>${Q.actions("项目操作", [["删除项目…", "deleteGroup", "trash", "D"]])}</div>
      </div>
    </div>`;
  }
  // The specimen stores changes only while navigating this preview.
  function bindGroup(app) {
    const fields = $(".group-settings", app);
    if (!fields) return;
    const remote = !!$(".group-head .host-label", app);
    const key = app.groupKey;
    const values = app.groupPrefs.get(key) ?? {
      name: key,
      cwd: (remote ? "/Users/demo/Projects/" : "C:\\Projects\\") + (key === "Quattro" ? "quattro" : key),
      budget: "30",
      channel: "",
    };
    if (remote) {
      Q.all("[data-local]", fields).forEach((node) => node.remove());
      const cwd = $("[name=cwd]", fields);
      const path = document.createElement("span");
      path.className = "directory";
      path.textContent = values.cwd;
      cwd.nextElementSibling.hidden = false;
      cwd.replaceWith(path);
    }
    for (const input of Q.all("[name]", fields)) {
      const field = input.name;
      if (field === "channel") Q.setChoice(input, values[field]);
      else input.value = values[field];
      if (field === "cwd") input.title = input.value;
      if (field === "budget") {
        input.oninput = () => {
          const invalid = !/^\d+$/.test(input.value.trim()) || !Number.isSafeInteger(Number(input.value));
          input.setAttribute("aria-invalid", String(invalid));
          $("#budget-error", fields).textContent = invalid ? "请输入非负整数" : "";
        };
      }
      const commit = () => {
        if (input.getAttribute("aria-invalid") === "true") return;
        let value = input.value.trim();
        if (field === "budget" && value) {
          const n = Number(value);
          value = Number.isFinite(n) && n >= 0 ? String(Math.round(n)) : "";
        }
        if (!value && field !== "channel") value = values[field];
        input.value = value;
        if (value === values[field]) return;
        values[field] = value;
        app.groupPrefs.set(key, values);
        if (field === "cwd") {
          input.title = value;
        }
        if (field === "name") Q.refreshGroupNames(app);
      };
      if (field === "channel") input.onchange = commit;
      else {
        input.onblur = commit;
        input.onkeydown = (event) => {
          if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) input.blur();
        };
      }
    }
  }
  function branchLine(repo, branch, path) {
    const caption = repo && repo !== branch ? `<span class="repo clip">${Q.esc(repo)}</span>` : "";
    return `<div class="branch-name line meta" ${Q.tip(path + " · " + branch)}>
      ${caption}${i("branch", "inline")}<span class="clip fill">${Q.esc(branch)}</span>
    </div>`;
  }
  function changeList(clean) {
    return `<div class="stack listing change-list">
      ${branchLine("quattro", clean ? "master" : "q/104-library-tab", "C:\\Projects\\quattro")}
      ${clean ? Q.paneState("已全部提交")
        : file("LibraryTab.tsx", "file", "diff", "+54  −8") + file("library.css", "file", "diff", "+32  −2") + file("zh-CN.json", "file", "diff", "+18")}
      ${clean ? "" : branchLine("q/105-save", "q/105-save", "C:\\Projects\\quattro.worktrees\\105-save") + file("library.css", "file", "diff", "+4  −2")}
    </div>`;
  }
  const content = (key, id, library) =>
    ({
      organize: () => Q.organizer(library),
      library: () => listing(library),
      libraryDoc: () => article(id, library),
      changes: () => changeList(false),
      changesClean: () => changeList(true),
      graph: () => `<div class="stack listing change-list"><h4>最近提交</h4>
        ${file("支持浏览知识库", "", "diff", "", "a42f3c9")}${file("添加版本记录", "", "diff", "", "c8df972")}</div>`,
      diff: () => Q.diff(id, changes[id]),
      files: () => Q.browser(),
      preview: () =>
        Object.hasOwn(files, id)
          ? `<div class="detail stack">${back("文件")}<h2>${Q.esc(id)}</h2><small>quattro · 只读</small>
            ${fileSource(files[id])}${btn("打开", "external", "external")}</div>`
          : `<div class="detail stack">${back("文件")}<h2>四季布偶.svg</h2><small>design / brand · 82 KB</small>${sheet()}${btn("下载并打开", "download", "download", "primary")}</div>`,
      group: groupSettings,
      groupRemote: groupSettings,
    })[key]?.();
  // One run in the member window (apps/gui MemberRunList.tsx, RunLog.tsx): a row that unfolds its steps.
  function runLog(when, run, status = "ok", open = false) {
    const glyph = { running: "stage-active", ok: "stage-done", failed: "stage-blocked", stopped: "stop" }[status];
    const kind = { terminal: "cmd", edit: "edit", search: "read", warning: "error", stop: "done" };
    const total = (run.tokens || []).reduce((sum, n) => sum + n, 0);
    const meta = [total ? `${(total / 1000).toFixed(1)}k tokens` : "", run.time || ""].filter(Boolean).join(" · ");
    const raw = run.recent.map(([k, action, target]) => [k, action, target].filter(Boolean).join("  ")).join("\n");
    return `<div class="turn"><button class="run-row run-${status}" aria-expanded="${open}" data-act="runRow">
        <span class="run-row-main"><span class="run-chevron" aria-hidden="true">${i("next", "inline")}</span>
          <span class="run-glyph" aria-hidden="true">${i(glyph)}</span><time class="run-when">${when}</time>
          <b class="run-steps clip fill">${run.steps} 步</b>${meta ? `<span class="run-meta">${meta}</span>` : ""}</span>
      </button>
      <div class="unfold${open ? " is-open" : ""}"${open ? "" : " inert"}><div><div class="runlog">
        <div class="runlog-bar"><button class="btn mini ghost runlog-view" data-act="runlogView">${i("terminal", "inline")}<span>原始日志</span></button></div>
        <ol class="runlog-steps">${run.recent
          .map(([k, action, target]) => `<li class="runlog-step runlog-step--${kind[k] || "text"}">${i(k, "inline")}<div class="runlog-body"><div class="runlog-title${k === "terminal" ? " mono" : ""}">${Q.esc([action, target].filter(Boolean).join(" "))}</div></div></li>`)
          .join("")}</ol>
        <pre class="log" hidden>${Q.esc(raw)}</pre>
      </div></div></div></div>`;
  }
  function profile(n, page, active) {
    const failed = page === "memberError" || page === "error", stopped = page === "memberStopped" || page === "stopped";
    const run = (page === "live" || page === "member") && (active || runs[n]);
    const previous = {
      steps: 18, tokens: [5812, 42860, 0, 2350], files: ["library.css"],
      recent: [["edit", "编辑", "library.css"], ["terminal", "运行", "pnpm lint"]],
    };
    const name = Q.shownName(n);
    const intro = `<div class="spread modal-title" data-name="${n}">
      <div class="profile-intro">${av(n, 56)}
        <div class="profile-name-row"><h2>${name}</h2></div>
        <p class="profile-facts"><span data-role>${team[n][1]}</span><span>${team[n][2]}</span><span>${team[n][3]}</span></p>
      </div>
      <span class="fill"></span>${btn("编辑职责", "editRole", "edit", "mini ghost")}${tool("close", "关闭", "dismiss")}
    </div>`;
    const body = `<div class="profile stack" data-name="${n}">
      ${failed || stopped ? `<div class="spread block run-notice">
        <span class="line ${failed ? "alert" : "dim"}" role="status">${i(failed ? "warning" : "stop")}${failed ? "上一轮出错" : "已停止"}</span>
        ${btn("重试", "retryRun", "retry", "mini retry-run")}</div>` : ""}
      ${run ? `<div class="line block">${Q.currentActivity(run.recent.at(-1))}${btn("停止本轮", "stop", "stop", "mini")}</div>` : ""}
      <section class="panel-card stack runs"><div class="spread"><h2>最近运行</h2></div>
        <div class="turn-list stack">
        ${run ? runLog("今天 14:26", run, "running", true) : ""}
        ${failed || stopped ? runLog("今天 14:24", {
          recent: [["terminal", "运行", "pnpm test"], [failed ? "warning" : "stop", failed ? "连接中断" : "已停止", ""]],
          files: [], steps: 2, time: "1 分 05 秒",
        }, failed ? "failed" : "stopped") : ""}
        ${runLog("今天 13:42", { ...previous, time: "6 分 12 秒" })}
        </div>
      </section>
      ${Q.memberSettings(n)}
    </div>`;
    return [name, body, "", intro];
  }
  function empty(page) {
    if (page === "loading")
      return `<div class="blank stack"><div class="line dim" role="status">${i("stage-active", "row")}正在加载…</div></div>`;
    if (page === "bootFailed")
      return `<div class="blank stack" role="alert">${QLogo.mark({ size: 48 })}<h1>没能启动后台</h1>
        <p class="dim">请退出 Quattro 后重新打开。</p>
        <div class="boot-reason"><pre tabindex="0" aria-label="错误详情">后台 20 秒内没在端口 47821 上启动，详情见 ~/.quattro/daemon.log。</pre></div>
      </div>`;
    return `<div class="blank stack">${QLogo.mark({ size: 54 })}<h1>还没有项目</h1>
      ${btn("新建项目", "new", "plus", "primary")}</div>`;
  }
  Object.assign(Q, { row, content, profile, empty, bindGroup });
})();
