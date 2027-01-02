// In-group find works on the preview's fixture. In the app, page the group's
// history newest first, deduplicate by message id and keep the current id stable.
(() => {
  const { $, all, i, tool, message, choice } = Q;
  const findPages = {
    chatHeader: "对话 · 顶栏",
    folderMenu: "对话 · 工作目录操作",
    find: "搜索当前对话 · 定位原文",
    findSender: "搜索当前对话 · 发言人",
    findEmpty: "搜索当前对话 · 未输入",
    findLoading: "搜索当前对话 · 搜索中",
    findNone: "搜索当前对话 · 无结果",
    latest: "回到最新 · 浏览历史",
    latestNew: "回到最新 · 新消息",
    latestMention: "回到最新 · 新消息与提及",
  };
  const folderActions = (remote) => `<div class="folder-actions">
    <button class="folder-link" data-act="folderFiles" aria-label="在文件中查看工作目录">${i("folder", "row")}<span class="clip"></span></button>
    ${Q.actions("工作目录操作", [
      ...(remote ? [] : [["打开工作目录", "openFolder", "folder-open", "O"]]),
      ["复制路径", "copyFolder", "copy", "C"],
    ], true, "chevron-down")}
  </div>`;
  function refreshFolder(app) {
    const link = $(".folder-actions .folder-link", app);
    if (!link) return;
    const root = $(".group-head .host-label", app) ? "/Users/demo/Projects/" : "C:\\Projects\\";
    const path = app.groupPrefs.get(app.groupKey)?.cwd ?? root + (app.groupKey === "Quattro" ? "quattro" : app.groupKey);
    link.title = path;
    const parts = path.split(/[\\/]/).filter(Boolean);
    $(".clip", link).textContent = parts.length > 2 ? "…/" + parts.slice(-2).join("/") : path;
  }
  const findTrigger = () => `<button class="ib find-trigger" aria-label="搜索当前对话"
    aria-keyshortcuts="${Q.modifier}+F" title="搜索当前对话 (${Q.modifier === "Meta" ? "⌘" : "Ctrl+"}F)">${i("search", "control")}</button>`;

  const findHistory = () => `<div class="history"><div class="stream">
    ${Q.system("今天 · 13:42", "day")}
    ${message("boss", "把上周定下来的头像和导出尺寸一起放到项目知识库里。", "13:42", "", "", true)}
    ${message("lead", "已有的设计稿保留原图，再加一份尺寸说明。@iris 麻烦把定稿发在对话里。", "13:44")}
    ${message("iris", "这里是五个头像的定稿，源文件里保留了独立图层。", "13:52", Q.sheet())}
    ${message("mira", "这份附件已经存入知识库。再上传同名文件时会自动编号，保留两份。", "13:58")}
    ${message("boss", "聊天里看到的是缩略图，存进去的也会被压缩吗？", "14:01", "", "", true)}
    ${message("mira", "不会。预览只加载缩略图，存入知识库时会直接复制原图，文件名和格式都不变。", "14:02")}
    ${message("lead", "我让 @kai 对比一下两台电脑上的文件，再试一次版本恢复。", "14:04")}
    ${message("kai", "在 MacBook 上打开了「四季布偶.svg」，和 Windows 上的原图一致。", "14:09")}
    ${message("boss", "再试下把旧版本恢复回来，看看刚传的那份还在不在。", "14:12")}
    ${message("kai", "恢复后新增了一个版本，原图仍可以从版本记录里下载。", "14:16", Q.steps(Q.runs.kai, false))}
    ${message("iris", "尺寸说明也补好了。侧栏用 28 像素，聊天用 34 像素。", "14:18")}
    ${message("lead", `${Q.ref(103, "恢复指定版本")} 已核对。还要确认远程电脑断开再连接时的同步情况。`, "14:19")}
    ${message("otto", "MacBook 已重新连接，正在同步最近的改动。", "14:21")}
    ${message("mira", "文件列表和预览都已更新，缩略图没有再用旧缓存。", "14:23")}
    ${message("kai", "两端的原图校验值一致，历史版本也都能正常打开。", "14:25")}
    ${message("lead", '<span class="mention mention--boss">@boss</span> 原图和尺寸说明已放在知识库的「设计」文件夹里。', "14:26")}
  </div></div>`;

  function findBar(page) {
    const senders = [
      { id: "", name: "所有人", icon: i("people") },
      { id: "boss", name: "我", icon: Q.av("you", 18) },
      ...Q.roster(page).map(([name]) => ({ id: name, name, icon: Q.av(name, 18) })),
    ];
    return `<div class="chat-find" role="search" aria-label="搜索当前对话">
      <div class="input-wrap">${i("search")}
        <input type="search" placeholder="搜索当前对话" aria-label="搜索当前对话" autocomplete="off" spellcheck="false">
        <span class="find-count" role="status" aria-live="polite" aria-atomic="true"></span>
      </div>
      ${choice("发言人", senders, "", 'title="按发言人筛选"')}
      ${tool("up", "更早一条 (Enter)", "older", "find-older")}
      ${tool("down", "较新一条 (Shift+Enter)", "newer", "find-newer")}
      ${tool("close", "关闭搜索，留在此处 (Esc 返回原位)", "stay", "find-close")}
    </div>`;
  }

  // Mark the rendered words without replacing the Markdown or changing line breaks.
  function matches(row, term) {
    const ranges = [];
    for (const el of all(".by > b, .text", row)) {
      const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node; (node = nodes.nextNode());) {
        const text = node.data.toLowerCase();
        for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + term.length)) {
          const range = new Range();
          range.setStart(node, at);
          range.setEnd(node, at + term.length);
          ranges.push(range);
        }
      }
    }
    return ranges;
  }

  function bindFind(app, page) {
    const history = $(".history", app), head = $(".heading-in", app), trigger = $(".find-trigger", head);
    refreshFolder(app);
    const folder = $(".folder-actions", head);
    folder.oncontextmenu = (e) => {
      e.preventDefault();
      $(".tool", folder).click();
    };
    folder.onkeydown = (e) => {
      if (e.shiftKey && e.key === "F10") {
        e.preventDefault();
        $(".tool", folder).click();
      }
    };

    // New = incoming chat messages since detaching, not the distance to the
    // last row. Visiting history must never manufacture an unread count.
    const mention = page === "latestMention";
    const revealDistance = head.closest(".group-head").clientHeight;
    let unread = page === "latestNew" || mention ? 3 : 0;
    const latest = document.createElement("button");
    latest.className = "jump-latest";
    latest.hidden = true;
    $(".dock", app).prepend(latest);
    function count() {
      latest.innerHTML = i("end") + (unread ? `<span>${unread} 条新消息</span>` : "回到最新");
      if (unread && mention) latest.insertAdjacentHTML("beforeend", '<span class="latest-mention">@你</span>');
      latest.setAttribute("aria-label", unread ? `回到最新，${unread} 条新消息${mention ? "，有人提及你" : ""}` : "回到最新");
    }
    function updateLatest() {
      const gap = history.scrollHeight - history.clientHeight - history.scrollTop;
      if (gap < 4) {
        latest.hidden = true;
        if (unread) {
          unread = 0;
          count();
        }
      } else if (gap > revealDistance || unread) latest.hidden = false;
    }
    count();
    app.updateLatest = updateLatest;
    latest.onclick = () => {
      close(false);
      history.scrollTop = history.scrollHeight;
      updateLatest();
      $(".composer textarea", app).focus({ preventScroll: true });
    };

    let bar, input, sender, status, older, newer, origin, focus, timer;
    let hits = [], index = 0;
    function clear() {
      clearTimeout(timer);
      $(".find-current", history)?.classList.remove("find-current");
      CSS.highlights?.delete("chat-hit");
      CSS.highlights?.delete("chat-active");
      hits = [];
      index = 0;
    }
    function go(to) {
      if (!hits[to]) return;
      index = to;
      const { row, ranges } = hits[index];
      $(".find-current", history)?.classList.remove("find-current");
      row.classList.add("find-current");
      CSS.highlights?.set("chat-active", new Highlight(...ranges));
      status.textContent = `${index + 1} / ${hits.length}`;
      older.disabled = index === hits.length - 1;
      newer.disabled = index === 0;
      const target = (ranges[0] || $(".text", row)).getBoundingClientRect();
      const box = history.getBoundingClientRect();
      history.scrollTop += target.top + target.height / 2 - box.top - box.height / 2;
      updateLatest();
    }
    function search(to = 0, loading = false) {
      clear();
      const term = input.value.trim().toLowerCase();
      older.disabled = newer.disabled = true;
      status.textContent = "";
      if (!term && !sender.value) return;
      status.innerHTML = `${i("loading", "inline")}搜索中…`;
      // The loading specimen holds the pending request until the next edit.
      if (loading) return;
      function resolve() {
        for (const row of all(".stream > .message", history).reverse()) {
          if (sender.value && row.dataset.name !== sender.value) continue;
          const ranges = term ? matches(row, term) : [];
          if (!term || ranges.length || row.dataset.name.toLowerCase().includes(term)) hits.push({ row, ranges });
        }
        if (!hits.length) {
          status.textContent = "未找到消息";
          return;
        }
        CSS.highlights?.set("chat-hit", new Highlight(...hits.flatMap((h) => h.ranges)));
        go(Math.min(to, hits.length - 1));
      }
      timer = setTimeout(resolve, 150);
    }
    // Save the first visible row and offset, so changing the column width
    // while searching does not change where Escape returns the reader.
    function bookmark() {
      if (history.scrollHeight - history.clientHeight - history.scrollTop < 4) return null;
      const top = history.getBoundingClientRect().top;
      const row = all(".stream > *", history).find((el) => el.getBoundingClientRect().bottom > top);
      return row && { row, offset: row.getBoundingClientRect().top - top };
    }
    function open() {
      if (!bar) {
        origin = bookmark();
        focus = app.contains(document.activeElement) ? document.activeElement : trigger;
        head.insertAdjacentHTML("beforeend", findBar(page));
        head.classList.add("finding");
        bar = $(".chat-find", head);
        input = $("input", bar);
        sender = $(".select-trigger", bar);
        status = $(".find-count", bar);
        older = $(".find-older", bar);
        newer = $(".find-newer", bar);
        input.oninput = (e) => { if (!e.isComposing) search(); };
        sender.onchange = () => {
          search();
          input.focus();
        };
        older.disabled = newer.disabled = true;
        bar.onclick = (e) => {
          const button = e.target.closest(".tool");
          if (!button) return;
          e.stopPropagation();
          if (button === older) go(index + 1);
          else if (button === newer) go(index - 1);
          else return close(false);
          input.focus();
        };
      }
      input.focus({ preventScroll: true });
      input.select();
    }
    function close(restore) {
      if (!bar) return;
      clear();
      bar.remove();
      head.classList.remove("finding");
      bar = null;
      if (restore) {
        if (origin?.row.isConnected) {
          const top = origin.row.getBoundingClientRect().top - history.getBoundingClientRect().top;
          history.scrollTop += top - origin.offset;
        } else history.scrollTop = history.scrollHeight;
      }
      focus.focus({ preventScroll: true });
      updateLatest();
    }
    trigger.onclick = open;
    app.clearFind = clear;
    app.findKey = (e) => {
      if (e.isComposing || e.keyCode === 229 || $(".shade, :popover-open", app)) return false;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") open();
      else if (!bar) return false;
      else if (e.key === "Escape" && !$(".picker", app)) close(true);
      else if (e.target === input && ["ArrowUp", "ArrowDown", "Enter"].includes(e.key)) {
        go(index + (e.key === "ArrowDown" || (e.key === "Enter" && e.shiftKey) ? -1 : 1));
      } else return false;
      e.preventDefault();
      return true;
    };

    if (page === "folderMenu") $(".tool", folder).click();
    if (page.startsWith("latest")) {
      all(".message", history)[5].scrollIntoView({ block: "center" });
      updateLatest();
    }
    if (Object.hasOwn(findPages, page) && page.startsWith("find")) {
      open();
      if (page !== "findEmpty") {
        input.value = page === "findNone" ? "印刷样张" : "原图";
        search(3, page === "findLoading");
      }
      if (page === "findSender") sender.click();
    }
  }
  Object.assign(Q, { findPages, findTrigger, findHistory, folderActions, refreshFolder, bindFind });
})();
