Q.sections.primitives = (el) => {
  const { head, part, sample, token } = Q;
  const colors = [
    ["surface-window", "项目列表"],
    ["surface-side", "thread 和侧栏"],
    ["surface-column", "对话"],
    ["surface-card", "卡片"],
    ["surface-field", "输入框"],
    ["surface-control", "按钮"],
    ["surface-menu", "菜单"],
    ["surface-dialog", "弹窗"],
    ["surface-active-row", "选中行"],
    ["surface-tab", "选中页签"],
    ["surface-hover", "悬停"],
    ["surface-press", "按下"],
    ["text-1", "正文与姓名"],
    ["text-2", "辅助信息"],
    ["text-3", "时间与计数"],
    ["text-4", "禁用"],
    ["placeholder", "空字段提示"],
    ["focus", "键盘焦点"],
    ["signal", "待决定和提及"],
    ["dot-signal", "待决定计数底"],
    ["on-signal", "待决定数字"],
    ["bad", "错误"],
    ["good", "完成"],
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
      "正文和姓名用第一级，辅助信息用第二级，时间、职责和数量用第三级，禁用项用第四级。空字段提示单独使用 --placeholder，在悬浮面上也保持原色。下图标出各级文字的 OKLCH 明度。底色和文字都保持中性灰。",
      `<div class="plate stack ramps">${ramp("深色文字", field("graphite"))}${ramp("浅色文字", field("paper"))}</div>`,
    ) +
    part(
      "色彩与层次",
      "项目列表、对话、侧栏各有底色。选中面与悬停面分开。琥珀色计数用深色数字，深浅主题都一样。指向色样可查看变量名。",
      themes,
    ) +
    part(
      "中英文排版",
      "「银雕」字阶覆盖 11–21 px。控件和标签用 13/20（450），正文用 14/22，宽屏阅读用 15/24，小标题 16/24，弹窗和页面标题 18/26，主标题 21/29。时间和计数用 12 px 等宽数字。Windows 中文优先用内置思源黑体，生僻字回落到微软雅黑，西文用 Segoe UI；macOS 中文优先用苹方。",
      `<div class="plate">${Object.entries({
        display: "年鉴封面设计",
        title: "新建项目",
        heading: "成员设置",
        reading: "附件已经同步到 MacBook，可以直接预览。",
        body: "mira 正在编辑资料",
        label: "外观与语言 · 按钮标签",
        meta: "26 步　186.2k tokens　8分 44秒",
        micro: "Ctrl K",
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
      "「银雕」间距步进 u1–u10（2 / 4 / 6 / 8 / 12 / 16 / 20 / 24 / 32 / 40 px）。紧凑控件高 26 px（hit-s），常规控件高 32 px（hit），标题和大控件高 38 px（hit-l），单行列表用 panel-row（32 px），双行用 row-l（48 px）。",
      sample("u1–u10 间距步进", grouping("u1 u2 u3 u4 u5 u6 u7 u8 u9 u10", "space")),
    ) +
    part(
      "圆角与间距",
      "「银雕」五档圆角 r1–r5（4 / 7 / 10 / 14 / 18 px）加胶囊（999 px）。行内徽章与复选框 4 px，按钮、输入框、列表行与提示 7 px，菜单、卡片与分段底槽 10 px，弹窗 14 px，大型容器 18 px。内层圆角与外层同心。",
      sample("r1–r5 圆角", grouping("r1 r2 r3 r4 r5", "corner")),
    ) +
    part(
      "边界与焦点",
      "用底色和间距分区。选中行只抬高一层，按下时原位变色。输入框在悬停和编辑时加深边缘，按 Tab 时保留清楚的焦点轮廓。",
      ["graphite", "paper"].map((theme) =>
        `<div data-theme="${theme}" class="plate edge-demo">
         <div class="edge-examples">${["常态","悬停","选中","按下"].map((label) => `<span>${label}</span>`).join("")}</div>
         <div class="edge-examples">${["常态输入","悬停输入","正在输入","键盘焦点"].map((label) => `<span>${label}</span>`).join("")}</div>
        </div>`,
      ).join(""),
    ) +
    part(
      "表面和投影",
      "卡片用底色分组，浮层才投影。提示贴近触发位置，菜单只遮挡局部。弹窗从出现的第一帧起就有实底，弹窗上的列表同样用实底。",
      ["graphite", "paper"].map((theme) =>
        `<div data-theme="${theme}" class="plate stack elevation-demo">
          <div class="elevation"><span>固定卡片</span><span>提示</span><span>菜单</span><span>弹窗</span></div>
          ${["depth-tip", "depth-menu", "depth-dialog"].map((key, j) => `<div class="elevation-values"><small>${["提示", "菜单与报错", "弹窗"][j]}</small><code data-depth="${key}"></code></div>`).join("")}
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
  Q.all("[data-color]", el).forEach((node) => {
    const swatch = node.previousElementSibling;
    const value = getComputedStyle(swatch).backgroundColor;
    node.textContent = value;
    node.title = "--" + node.dataset.color;
  });
};
