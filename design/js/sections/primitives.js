Q.sections.primitives = (el) => {
  const { head, part, sample, token } = Q;
  const colors = [
    ["surface-sunken", "凹槽"],
    ["surface-base", "衬底"],
    ["surface-main", "三栏"],
    ["surface-panel", "输入区"],
    ["surface-raised", "卡片"],
    ["surface-float", "菜单"],
    ["surface-hover", "悬停"],
    ["surface-press", "按下"],
    ["text-1", "标题"],
    ["text-2", "正文"],
    ["text-3", "次要"],
    ["text-4", "注记"],
    ["line-faint", "内层线"],
    ["line", "分区线"],
    ["line-strong", "输入框"],
    ["selected", "选中"],
    ["focus", "焦点"],
    ["signal", "待决定"],
    ["signal-fill", "计数底"],
    ["danger", "错误"],
    ["ok", "完成"],
  ];
  const grouping = (tokens, kind) =>
    `<div class="scales wrap line">${tokens
      .split(" ")
      .map(
        (key) => `<div class="measure">
    <span class="${kind}" style="--unit:var(--${key})"></span><small>${key} · ${token(key)}</small></div>`,
      )
      .join("")}</div>`;
  const themes = ["graphite", "paper"]
    .map(
      (
        theme,
        j,
      ) => `<div class="palette plate" data-theme="${theme}"><h3>${j ? "纸白" : "石墨"}</h3><div class="colors">
    ${colors.map(([key, name]) => `<span title="--${key}"><i style="background:var(--${key})"></i>${name}<small data-color="${key}"></small></span>`).join("")}
    </div></div>`,
    )
    .join("");
  function ramp(name, values) {
    return `<div><h3>${name}</h3><div class="ramp">${values
      .map((hex) => {
        const n = parseInt(hex.slice(1, 3), 16) / 255;
        const L = Math.pow((n + 0.055) / 1.055, 0.8) * 100;
        return `<span style="background:${hex};color:${L > 60 ? "#191919" : "#ffffff"}">${hex.toUpperCase()}<br>L ${L.toFixed(1)}</span>`;
      })
      .join("")}</div></div>`;
  }
  const field = (theme) => {
    const node = document.createElement("div");
    node.dataset.theme = theme;
    el.append(node);
    const shades = [1, 2, 3, 4].map((j) =>
      getComputedStyle(node)
        .getPropertyValue("--text-" + j)
        .trim(),
    );
    node.remove();
    return shades;
  };
  el.innerHTML =
    head(
      "设计原语",
      "先读懂谁在做什么，再看细节。明暗表达层次，琥珀只提示需要你作决定的地方。以下色值与尺寸直接读取页面使用的变量。",
    ) +
    part(
      "标志与字标",
      "沿用现有标志、颜色和字标。三段圆弧留出开口，第四笔沿 45° 伸出。窗口标志用 20 px，小尺寸作光学校正。",
      `<div class="pair">${["graphite", "paper"].map((t) => `<div data-theme="${t}" class="plate center">${QLogo.mark({ size: 68 })}${QWordmark.wordmark({ height: 23 })}</div>`).join("")}</div>`,
    ) +
    part(
      "中性灰阶",
      "文字按 OKLCH 明度分四级，标出百分比。深色每级相差约 8，浅色约 9.5。R、G、B 三通道相等，色度为零，没有色相。",
      `<div class="plate stack ramps">${ramp("深色文字", field("graphite"))}${ramp("浅色文字", field("paper"))}</div>`,
    ) +
    part(
      "色彩与层次",
      "三栏共用底色。浮层靠细边和遮罩与页面分离。悬停与按下使用半透明叠色。指向色样可查看变量名。",
      themes,
    ) +
    part(
      "中英文排版",
      "全应用只用 12、14、16 px，字重只用 400 和 600。14 px 用于正文和操作，12 px 用于注记，16 px 只命名独立页面或弹窗。Windows 使用 Segoe UI 和微软雅黑，macOS 使用系统字体和苹方。路径与代码使用等宽字体，macOS 优先使用 SF Mono 或 Menlo。时间和计数使用等宽数字。",
      `<div class="plate">${Object.entries({
        title: "新建群",
        emphasis: "正在编辑 LibraryTab.tsx",
        item: "mira　正在编辑资料",
        reading: "附件已经同步到 MacBook，可以直接预览。",
        meta: "26 步　186.2k tokens　8分 44秒",
        code: "pnpm test library",
      })
        .map(
          ([key, text]) =>
            `<div class="spread type-row"><span style="font:var(--${key})">${text}</span><small>${key}　${token(key).split(" var(")[0].split(' "')[0]}</small></div>`,
        )
        .join("")}
      <p class="explain">${token("font-sans")}</p><p class="explain">${token("font-mono")}</p></div>`,
    ) +
    part(
      "间距",
      "间距以 4 px 为基准，紧凑行按 2 px 微调。右侧面板外留 10 px，行内补 6 px，首行、头像和列表起点统一在 16 px。决定卡片内边距 20 px，弹窗 24 px。",
      sample("从相邻文字到章节", grouping("hair xs tight sm row-pad md lg xl section margin", "space")),
    ) +
    part(
      "控件圆角",
      "分栏用直线。复选框和键帽 4 px，输入框、按钮和提示 6 px，列表行与分段底槽 8 px，菜单与卡片 10 px，输入区和消息气泡 12 px，弹窗 14 px。菜单内缩 4 px，选项用 6 px，内外圆心对齐。原生窗口外角由系统绘制。",
      sample("内外轮廓", grouping("r-inline r-button r-row r-card r-block r-modal", "corner")),
    ) +
    part(
      "表面和投影",
      "主界面没有分区投影。附件、菜单与弹窗用投影提示层级。",
      `<div class="plate stack"><div class="elevation center"><span>窗口</span><span>对话区</span><span>浮起的附件</span></div><code>${token("lift")}</code></div>`,
    ) +
    part(
      "遮挡顺序",
      "正文与吸顶工具先排，菜单在其上。对话框拦截底层操作，结果提示最后出现。禁用透明度 " +
        token("disabled") +
        "，完整隐藏的操作仍可通过键盘聚焦显示。",
      `<div class="plate stack">${["body", "sticky", "menu", "dialog", "toast"].map((key, j) => `<div class="spread"><span>${["正文", "吸顶", "菜单", "对话框", "提示"][j]}</span><small>--z-${key}　${token("z-" + key)}</small></div>`).join("")}</div>`,
    );
  Q.all("[data-color]", el).forEach(
    (node) =>
      (node.textContent = getComputedStyle(node)
        .getPropertyValue("--" + node.dataset.color)
        .trim()),
  );
};
