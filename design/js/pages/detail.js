(() => {
  const { i, tool, btn, toggle, av, engine, team, runs, usage, metrics, sheet } = Q;
  const row = (title, value, help = "") =>
    `<div class="row-setting spread"><div class="fill">${title}${help ? `<br><small>${help}</small>` : ""}</div>${value}</div>`;
  const file = (name, icon = "file", action = "preview", meta = "") =>
    `<button class="line file" data-id="${name}" data-act="${action}">${i(icon)}<span class="clip fill">${name}</span><small>${meta}</small></button>`;
  const folder = (name, kids = "") =>
    `<details ${kids ? "open" : ""}><summary class="line">${i("chevron-right", 14)}${i("folder")}${name}</summary><div class="stack listing">${kids || "<small>空文件夹</small>"}</div></details>`;
  const doc = (name, info, by, time) => `<button class="stack document" data-id="${name}" data-act="libraryDoc">
    <span class="line">${name.endsWith("svg") ? `<span class="doc-preview">${Q.av("fox", 28)}</span>` : i("file")}<b class="clip">${name}</b></span>
    <span class="clip dim">${info}</span>
    <span class="line meta">${av(by, 18)}${by} · ${time}</span></button>`;
  const back = (title) => btn(title, "back", "reply", "mini ghost");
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
  function article(id) {
    const [source, title, intro, body] = articles[id];
    return `<div class="stack detail"><div class="spread">${back("资料")}${tool("more", "更多操作", "docMenu")}</div>
       <h2>${Q.esc(id)}</h2><small>${source}</small><div class="stack block"><h2>${title}</h2><p>${intro}</p><p>${body}</p></div>
       <div class="line wrap">${btn("编辑", "editDoc", "edit")}${btn("打开", "external", "external")}${btn("版本", "versions", "clock")}</div></div>`;
  }
  const content = (key, id) =>
    ({
      library: () => `<div class="stack listing">
      <div class="line section-title"><h3 class="fill">群资料</h3>${btn("新建", "createDoc", "plus", "mini")}${tool("attach", "添加文件", "upload", "mini")}</div>
      ${folder("设计", doc("四季布偶.svg", "成员头像 · 五个示例", "mira", "今天 14:19") + doc("尺寸说明.md", "小尺寸轮廓与留白", "iris", "昨天 17:04"))}
      ${doc("协作约定.md", "任务分工、命名和发版前的检查项", "lead", "今天 10:15")}
      ${folder("发版记录", doc("桌面端 0.1.19.md", "远程文件、群资料与同步", "kai", "昨天 16:20"))}
    </div>`,
      libraryDoc: () =>
        Object.hasOwn(articles, id)
          ? article(id)
          : `<div class="stack detail"><div class="spread">${back("资料")}${tool("more", "更多操作", "docMenu")}</div>
      <h2>四季布偶.svg</h2><small>mira · 今天 14:19 · 82 KB</small>${sheet()}
      <div class="line wrap">${btn("打开", "art", "external")}${btn("版本", "versions", "clock")}</div></div>`,
      changes:
        () => `<div class="stack listing"><div class="section-title line">${i("branch")}<b>quattro</b><span class="fill"></span>主目录</div>
      <small class="file">q/104-library-tab · 3 个文件</small>
      ${file("LibraryTab.tsx", "file", "diff", "+54  −8")}${file("library.css", "file", "diff", "+32  −2")}${file("zh-CN.json", "file", "diff", "+18")}
      <div class="section-title line"><b>最近提交</b></div>
      ${file("支持浏览群资料", "branch", "diff", "a42f3c9")}${file("添加版本记录", "branch", "diff", "c8df972")}
    </div>`,
      diff: () =>
        Object.hasOwn(changes, id)
          ? `<div class="stack detail">${back("改动")}<h2>${Q.esc(id)}</h2><pre>${changes[id][0] ? `<span class="alert">− ${changes[id][0]}</span>\n` : ""}<span class="ok">+ ${changes[id][1]}</span></pre></div>`
          : `<div class="stack detail">${back("改动")}<h2>LibraryTab.tsx</h2><small>apps/gui/src/features/library</small><pre>  const versions = await history(path);\n<span class="alert">− setCurrent(versions[0]);</span>\n<span class="ok">+ if (versions.length) {\n+   setCurrent(versions[0]);\n+ }</span></pre></div>`,
      files:
        () => `<div class="stack listing"><div class="line section-title"><b class="fill">quattro</b>${tool("external", "打开文件夹", "folder", "mini")}</div>
      ${folder("apps", file("gui", "folder", "folder"))}${folder("crates")}${folder("design", folder("brand", file("四季布偶.svg", "image")) + file("design.html"))}${file("Cargo.toml")}${file("README.md")}</div>`,
      preview: () =>
        Object.hasOwn(files, id)
          ? `<div class="detail stack">${back("文件")}<h2>${Q.esc(id)}</h2><pre>${files[id]}</pre>${btn("打开", "external", "external")}</div>`
          : `<div class="detail stack">${back("文件")}<h2>四季布偶.svg</h2><small>design / brand · 82 KB</small>${sheet()}${btn("下载到这台电脑并打开", "download", "download", "primary")}</div>`,
      group:
        () => `<div class="stack detail"><h3>群设置</h3>${row("群名", "Quattro")}${row("工作目录", tool("folder", "打开工作目录", "folder"), "C:/Projects/quattro")}
      ${row("暂停成员", toggle("暂停成员", false), "暂停期间不再叫醒成员")}
      ${row("群说明", tool("edit", "编辑群说明", "edit"), "桌面端体验和后台服务")}${btn("归档群", "archive", "folder", "ghost")}</div>`,
    })[key]?.();
  function profile(n) {
    const run = runs[n];
    return `<div class="profile"><div class="profile-in stack" data-name="${n}">
      <div class="line">${tool("reply", "返回对话", "chat")}${av(n, 56)}<div class="fill"><h1>${n}</h1><span class="dim">${team[n][1]}</span></div>${engine(n)}</div>
      ${run && n !== "iris" ? `<div class="stack block"><div class="spread wrap"><h3>当前一轮</h3>${metrics(run)}</div>${usage(run)}<div class="spread">${btn("运行日志", "log", "terminal", "mini")}${btn("停止本轮", "stop", "stop", "mini")}</div></div>` : ""}
      ${n === "iris" ? row("16:30 叫醒", "检查头像导出") : n === "otto" ? row("运行中的程序", "预览服务 · 5173") : ""}
      <div class="stack block"><h3>成员设置</h3>
        ${row("职责", btn("编辑", "edit", "edit", "mini"), team[n][1])}
        ${row("模型", engine(n))}
        ${n === "iris" ? "" : row("用量", "今天 1.2M · 累计 8.4M tokens")}
      </div>
      <div class="stack block"><h3>最近运行</h3>
        ${file("今天 13:42　18 步 · 6分 12秒", "stage-done", "log", "查看日志")}
        ${file("今天 10:26　7 步 · 1分 39秒", "stage-done", "log", "查看日志")}
      </div>
    </div></div>`;
  }
  const empty = () => `<div class="blank stack">${QLogo.mark({ size: 54 })}<h1>新建第一个群</h1>
    <p class="dim">选一个工作目录，再为这个群指定负责人。</p>${btn("新建群", "new", "plus", "primary")}</div>`;
  Object.assign(Q, { row, content, profile, empty });
})();
