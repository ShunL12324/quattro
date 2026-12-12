(() => {
  const { i, tool, btn, toggle, av, engine, team, runs, usage, metrics, sheet } = Q;
  const row = (title, value, help = "") =>
    `<div class="row-setting spread"><div class="fill">${title}${help ? `<br><small>${help}</small>` : ""}</div>${value}</div>`;
  const file = (name, icon = "file", action = "preview", meta = "") =>
    `<button class="line file" data-id="${name}" data-act="${action}">${i(icon)}<span class="clip fill">${name}</span><small>${meta}</small></button>`;
  const doc = ({ id, path, info, by, time }) => `<button class="document" data-id="${id}" data-act="libraryDoc">
    ${id.endsWith("svg") ? `<span class="doc-preview">${Q.av("fox", 24)}</span>` : i("file", 18)}<b class="clip">${Q.esc(Q.basename(path))}</b>
    <span class="clip dim">${info}</span>
    <span class="line meta">${av(by, 18)}${by} · ${time}</span></button>`;
  const back = (title) => btn(title, "back", "reply", "mini ghost");
  function listing({ docs } = Q.library()) {
    const groups = new Map();
    for (const d of docs) {
      if (!d.path) continue;
      const name = Q.parentFolder(d.path);
      groups.set(name, (groups.get(name) || "") + doc(d));
    }
    return [...groups].map(([name, rows]) => name
      ? `<details open><summary class="line">${i("chevron-right", 16)}${i("folder")}<span class="clip">${Q.esc(name.slice(0, -1))}</span></summary><div class="stack listing">${rows}</div></details>`
      : rows).join("") || "<small>暂无资料</small>";
  }
  const articles = {
    "协作约定.md": [
      "lead · 今天 10:15",
      "协作约定",
      "每张任务卡指定一位负责人。开发前写清目标和验收方式，完成时附上检查结果。",
      "发布前在本机和远程电脑各打开一次附件。",
    ],
    "尺寸说明.md": [
      "iris · 昨天 17:04",
      "头像尺寸",
      "对话用 36 px，成员行用 32 px，任务卡用 19 px。",
      "小尺寸隐藏针脚，保留眼睛、耳朵和外轮廓。",
    ],
    "桌面端 0.1.19.md": [
      "kai · 昨天 16:20",
      "桌面端 0.1.19",
      "远端文件可以下载到当前电脑。",
      "群资料支持按文件夹浏览、编辑和恢复旧版本。",
    ],
  };
  const files = {
    "design.html": "&lt;title&gt;Quattro · 设计系统&lt;/title&gt;",
    "Cargo.toml": '[workspace]\nmembers = ["crates/quattro"]',
    "README.md": "# Quattro\n\n在一个群里和你的团队一起工作。",
  };
  const changes = {
    "library.css": [".document { padding: 8px }", ".document { padding: 12px }"],
    "zh-CN.json": ["", '"restore": "恢复旧版本"'],
    支持浏览群资料: ["", "LibraryTab.tsx · library.css"],
    添加版本记录: ["", "store.rs · api.rs"],
  };
  function article(id = "四季布偶.svg", { docs } = Q.library()) {
    const item = docs.find((d) => d.id === id);
    if (!item?.path) return `<div class="stack detail">${back("资料")}<p>这份资料已移除。</p></div>`;
    const [source, title, intro, body] = articles[id] || ["mira · 今天 14:19 · 82 KB"];
    return `<div class="stack detail" data-doc="${id}"><div class="spread">${back("资料")}${tool("more", "更多操作", "docMenu")}</div>
       <h2 class="clip" title="${Q.esc(item.path)}">${Q.esc(Q.basename(item.path))}</h2><small>${source}</small>
       ${title ? `<div class="stack block"><h2>${title}</h2><p>${intro}</p><p>${body}</p></div>` : sheet()}
       <div class="line wrap">${title ? btn("编辑", "editDoc", "edit") : ""}${btn("打开", title ? "external" : "art", "external")}${btn("版本", "versions", "clock")}</div></div>`;
  }
  const content = (key, id, library) =>
    ({
      organize: () => Q.organizer(library),
      library: () => `<div class="stack listing">
      <div class="line section-title"><h3 class="fill">群资料</h3>${btn("整理", "organize", "tasks", "mini ghost")}${btn("新建", "createDoc", "plus", "mini")}${tool("attach", "添加文件", "upload", "mini")}</div>
      ${listing(library)}
    </div>`,
      libraryDoc: () => article(id, library),
      changes:
        () => `<div class="stack listing"><div class="section-title line">${i("branch")}<b>quattro</b><span class="fill"></span>主目录</div>
      <small class="file">q/104-library-tab · 3 个文件</small>
      ${file("LibraryTab.tsx", "file", "diff", "+54  −8")}${file("library.css", "file", "diff", "+32  −2")}${file("zh-CN.json", "file", "diff", "+18")}
      <div class="section-title line"><b>最近提交</b></div>
      ${file("支持浏览群资料", "branch", "diff", "a42f3c9")}${file("添加版本记录", "branch", "diff", "c8df972")}
    </div>`,
      diff: () => Q.diff(id, changes[id]),
      files: () => Q.browser(),
      preview: () =>
        Object.hasOwn(files, id)
          ? `<div class="detail stack">${back("文件")}<h2>${Q.esc(id)}</h2><pre>${files[id]}</pre>${btn("打开", "external", "external")}</div>`
          : `<div class="detail stack">${back("文件")}<h2>四季布偶.svg</h2><small>design / brand · 82 KB</small>${sheet()}${btn("下载到这台电脑并打开", "download", "download", "primary")}</div>`,
      group:
        () => `<div class="stack detail"><h3>群设置</h3>${row("群名", "Quattro")}${row("工作目录", tool("folder", "打开工作目录", "folder"), "C:/Projects/quattro")}
      ${row("暂停成员", toggle("暂停成员", false).replace('data-act="toggle"', 'data-act="pauseGroup"'), "暂停期间不再叫醒成员")}
      ${row("群说明", tool("edit", "编辑群说明", "edit"), "桌面端体验和后台服务")}${btn("归档群", "archive", "folder", "ghost")}</div>`,
    })[key]?.();
  function profile(n, page) {
    const failed = page === "memberError", stopped = page === "memberStopped";
    const run = !failed && !stopped && n !== "iris" && runs[n];
    return `<div class="profile"><div class="profile-in stack" data-name="${n}">
      <div class="line">${tool("reply", "返回对话", "chat")}${av(n, 56)}<div class="fill"><h1>${n}</h1><span class="dim" data-role>${team[n][1]}</span></div><span data-identity>${engine(n)}</span></div>
      ${failed || stopped ? `<div class="spread block run-notice">
        <span class="line ${failed ? "alert" : "dim"}" role="status">${i(failed ? "warning" : "stop")}${failed ? "上一轮出错，可重试" : "已停止"}</span>
        ${btn("重试", "retryRun", "retry", "mini")}</div>` : ""}
      ${run ? `<div class="stack block"><div class="spread wrap"><h3>当前一轮</h3>${metrics(run)}</div>${usage(run)}<div class="spread">${btn("运行日志", "log", "terminal", "mini")}${btn("停止本轮", "stop", "stop", "mini")}</div></div>` : ""}
      ${Q.memberSettings(n)}
      <div class="stack block"><h3>最近运行</h3>
        ${failed || stopped ? file(failed ? "今天 14:24　连接中断" : "今天 14:24　已停止", failed ? "warning" : "stop", "log", "查看日志") : ""}
        ${file("今天 13:42　18 步 · 6分 12秒", "stage-done", "log", "查看日志")}
        ${file("今天 10:26　7 步 · 1分 39秒", "stage-done", "log", "查看日志")}
      </div>
    </div></div>`;
  }
  function empty(page) {
    if (page === "loading")
      return `<div class="blank stack"><div class="line dim" role="status">${i("stage-active", 16)}正在读取群列表…</div></div>`;
    if (page === "bootFailed")
      return `<div class="blank stack" role="alert">${QLogo.mark({ size: 48 })}<h1>没能启动后台</h1>
        <p class="dim">请退出 Quattro 后重新打开。如果仍然无法启动，请查看日志。</p>
        <div class="boot-reason line">${i("warning", 16)}<pre tabindex="0" aria-label="错误详情">后台 20 秒内没在端口 47821 上启动，详情见 ~/.quattro/daemon.log。</pre></div>
      </div>`;
    return `<div class="blank stack">${QLogo.mark({ size: 54 })}<h1>新建第一个群</h1>
      <p class="dim">选一个工作目录，再为这个群指定负责人。</p>${btn("新建群", "new", "plus", "primary")}</div>`;
  }
  Object.assign(Q, { row, content, profile, empty });
})();
