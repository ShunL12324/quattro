(() => {
  const { $, i, root, query, tool, sections, mount, pages, pageName, animate } = Q;
  if ($("#preview")) {
    mount($("#preview"), pageName(query.get("p")));
    return;
  }

  const chapters = {
    primitives: "设计原语",
    icons: "图标与头像",
    components: "组件",
    motion: "动效",
    layout: "布局与数据",
    pages: "页面",
  };
  const guide = $("#guide"),
    chapter = $("#chapter");
  let current, page;
  function toolbar() {
    const choice = `<select id="pageName" aria-label="预览页面">${Object.entries(pages)
      .map(([k, v]) => `<option value="${k}" ${k === page ? "selected" : ""}>${v}</option>`)
      .join("")}</select>`;
    guide.innerHTML = `<div class="line guide-id">${QLogo.mark({ size: 24 })}<b>设计系统</b></div>
      <nav class="line">${Object.entries(chapters)
        .map(([key, label]) => `<a href="#${key}" ${key === current ? 'aria-current="page"' : ""}>${label}</a>`)
        .join("")}</nav>
      <div class="line guide-tools">${current === "pages" ? Q.btn(page === "story" ? "重播" : "演示", "tour", page === "story" ? "retry" : "play", "primary mini") + choice + `<a class="tool" target="_blank" href="${Q.sceneLink(page)}" title="打开独立窗口" aria-label="打开独立窗口">${i("external", "control")}</a>` : ""}
      ${tool("theme", "切换深浅主题", "theme")}${Q.btn(Q.reduced() ? "动效减少" : "动效完整", "motion", Q.reduced() ? "play" : "pause", "mini ghost", `title="${Q.reduced() ? "切换至完整动效" : "切换至减少动效"}"`)}</div>`;
    $("#pageName")?.addEventListener("change", (e) => jump(e.target.value));
  }
  function jump(key) {
    if (location.hash === "#pages/" + key) return render();
    location.hash = "pages/" + pageName(key);
  }
  function render() {
    const [hash, key] = location.hash.slice(1).split("/");
    current = Object.hasOwn(chapters, hash) ? hash : "pages";
    page = pageName(key || page);
    toolbar();
    window.scrollTo(0, 0);
    chapter.scrollTop = 0;
    chapter.className = current === "pages" ? "showcase" : "handbook";
    if (current === "pages") mount(chapter, page);
    else {
      $(".desktop", chapter)?.clearFind?.();
      sections[current](chapter);
    }
    animate(chapter, [{ opacity: 0.6 }, { opacity: 1 }], "fade");
  }
  const head = (title, desc) =>
    `<header class="intro"><div class="eyebrow">QUATTRO　 /　 0${Object.keys(chapters).indexOf(current) + 1}</div><h1>${title}</h1><p>${desc}</p></header>`;
  const part = (name, note, body, cls = "") =>
    `<section class="spec-part ${cls}"><div><h2>${name}</h2><p>${note}</p></div><div class="samples">${body}</div></section>`;
  const sample = (name, html, cls = "") =>
    `<figure class="sample ${cls}"><figcaption>${name}</figcaption>${html}</figure>`;
  Object.assign(Q, { toolbar, jump, head, part, sample });
  window.addEventListener("hashchange", render);
  render();
})();
