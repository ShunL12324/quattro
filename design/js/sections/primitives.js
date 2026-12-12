Q.sections.primitives = (el) => {
  const { head, part, sample, token } = Q;
  const colors = [
    ["surface-sunken", "凹槽"],
    ["surface-base", "窗口"],
    ["surface-main", "对话"],
    ["surface-panel", "面板"],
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
      "色彩与层次",
      "窗口、对话区、侧面板和控件依次分出色阶。纸白的浮层靠细边和遮罩与白卡分离。悬停与按下使用半透明叠色。指向色样可查看变量名。",
      themes,
    ) +
    part(
      "中英文排版",
      "中文优先苹方和微软雅黑，西文跟随系统。时间、计数和日志按等宽数字排。仅路径、代码用等宽字体。标题与正文靠字重和行高区分。",
      `<div class="plate">${Object.entries({
        title: "群资料库",
        heading: "恢复旧版本",
        item: "mira　正在编辑资料",
        reading: "附件已经同步到 MacBook，可以直接预览。",
        control: "查看历史版本",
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
      "4 px 为基准，2 px 用于同一条信息内的微调。成员行左右 10 px，卡片 12 px，大面板 16 px。",
      sample("从相邻文字到章节", grouping("hair xs sm md lg xl section margin", "space")),
    ) +
    part(
      "同心圆角",
      "内圆角等于外圆角减去内缩。任务卡 16 减 6 得 10，输入框 20 减 8 得 12。圆胶囊只用于短计数。",
      sample("内外轮廓", grouping("r-inline r-button r-row r-card r-block r-modal", "corner")),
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
