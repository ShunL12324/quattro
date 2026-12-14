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
    ["text-1", "正文与姓名"],
    ["text-2", "辅助信息"],
    ["text-3", "时间与计数"],
    ["text-4", "占位与禁用"],
    ["line-faint", "内层线"],
    ["line", "常规边线"],
    ["line-strong", "强调边线"],
    ["focus-glow", "输入光晕"],
    ["selected", "选中"],
    ["focus", "键盘焦点"],
    ["signal", "待决定和提到你的 @"],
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
      "先读懂谁在做什么，再看细节。明暗表达层次，待决定和提到你的 @ 用琥珀色。以下色值与尺寸直接读取页面使用的变量。",
    ) +
    part(
      "标志与字标",
      "沿用现有标志、颜色和字标。三段圆弧留出开口，第四笔沿 45° 伸出。窗口标志用 20 px，小尺寸作光学校正。",
      `<div class="pair">${["graphite", "paper"].map((t) => `<div data-theme="${t}" class="plate center">${QLogo.mark({ size: 68 })}${QWordmark.wordmark({ height: 23 })}</div>`).join("")}</div>`,
    ) +
    part(
      "中性灰阶",
      "正文和姓名用第一级，辅助信息用第二级，时间、职责和数量用第三级。第四级只用于占位和禁用。下图标出各级文字的 OKLCH 明度。底色和文字都保持中性灰。",
      `<div class="plate stack ramps">${ramp("深色文字", field("graphite"))}${ramp("浅色文字", field("paper"))}</div>`,
    ) +
    part(
      "色彩与层次",
      "三栏共用底色。浮层靠细边和遮罩与页面分离。悬停与按下使用半透明叠色。指向色样可查看变量名。",
      themes,
    ) +
    part(
      "中英文排版",
      "正文用 14 px 常规字重，连续阅读行高 22 px，列表行高 20 px。时间和计数用 12 px 等宽数字。姓名和表单标签用常规字重，行内强调用 500，只有当前页面或弹窗标题使用 600。Windows 中文优先用内置思源黑体，生僻字回落到微软雅黑，西文用 Segoe UI。macOS 中文优先用苹方。",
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
      "布局间距用 4、8、12、16、24 或 32 px。6 和 10 px 留给控件内部。常规控件高 32 px，单行列表高 36 px，双行列表高 44 px。右栏内容起点统一在 16 px。",
      sample("从相邻文字到章节", grouping("xs sm md lg section margin", "space")),
    ) +
    part(
      "圆角与间距",
      "A+ 圆角分五档。行内标签 4 px，按钮、输入框和列表行 8 px，菜单和提示 10 px，卡片与输入区 12 px，弹窗 14 px。成员行展开成卡片时仍用 8 px 圆角。原生窗口外角由系统绘制。内层圆角减去内缩距离，分段选中块为 5 px，菜单项和附件预览为 6 px。",
      sample("内外轮廓", grouping("r-inline r-button r-menu r-card r-modal", "corner")),
    ) +
    part(
      "边界与焦点",
      "分组间用弱线，分栏、输入框、卡片和浮层共用常规线，指向输入框时用强线。输入时在强线外加 3 px 淡光晕。按 Tab 时，独立按钮的 2 px 焦点框向外留 2 px，紧邻选项的焦点框向内收 2 px。错误输入保留红色边线。",
      ["graphite", "paper"].map((theme) =>
        `<div data-theme="${theme}" class="plate edge-demo">
         <div class="edge-examples">${["常态","悬停","选中","按下"].map((label) => `<span>${label}</span>`).join("")}</div>
         <div class="edge-examples">${["常态输入","悬停输入","正在输入","键盘焦点"].map((label) => `<span>${label}</span>`).join("")}</div>
        </div>`,
      ).join(""),
    ) +
    part(
      "表面和投影",
      "分栏、消息、附件和决定卡只保留底色或单道细边。图上按钮和拖放缩略图只用 1 px 偏移、3 px 模糊的贴边影。提示贴近触发位置，菜单和浮动报错遮盖局部，弹窗覆盖整页。下方列出各层的实际阴影值。深色弹窗的投影向下偏移 16 px，模糊范围 48 px。浅色弹窗沿用较淡的双层投影。",
      ["graphite", "paper"].map((theme) =>
        `<div data-theme="${theme}" class="plate stack elevation-demo">
          <div class="elevation"><span>固定卡片</span><span>提示</span><span>菜单</span><span>弹窗</span></div>
          ${["shadow-tip", "shadow", "shadow-dialog"].map((key, j) => `<div class="elevation-values"><small>${["提示", "菜单与报错", "弹窗"][j]}</small><code data-depth="${key}"></code></div>`).join("")}
        </div>`,
      ).join(""),
    ) +
    part(
      "遮挡顺序",
      "正文与吸顶工具先排，菜单在其上。对话框拦截底层操作，结果提示最后出现。禁用透明度 " +
        token("disabled") +
        "，完整隐藏的操作仍可通过键盘聚焦显示。",
      `<div class="plate stack">${["body", "sticky", "menu", "dialog", "toast"].map((key, j) => `<div class="spread"><span>${["正文", "吸顶", "菜单", "对话框", "提示"][j]}</span><small>--z-${key}　${token("z-" + key)}</small></div>`).join("")}</div>`,
    );
  Q.all("[data-depth]", el).forEach((node) => {
    node.textContent = getComputedStyle(node).getPropertyValue("--" + node.dataset.depth).trim();
  });
  Q.all("[data-color]", el).forEach(
    (node) =>
      (node.textContent = getComputedStyle(node)
        .getPropertyValue("--" + node.dataset.color)
        .trim()),
  );
};
