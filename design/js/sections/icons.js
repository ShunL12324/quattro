Q.sections.icons = (el) => {
  const { head, part, sample, i, av } = Q;
  const labels = {
    messaging: "消息",
    tasks: "任务与阶段",
    work: "工作数据",
    team: "成员",
    actions: "操作",
    system: "系统",
    window: "窗口",
  };
  const list = Object.entries(QIcons.ICONS);
  const tile = (name) =>
    `<button class="glyph" data-replay="${name}">${i(name, "large")}<small>${name}</small></button>`;
  const groups = [...new Set(list.map(([, g]) => g.group))]
    .map((key) =>
      sample(
        labels[key] || key,
        `<div class="glyphs">${list
          .filter(([, g]) => g.group === key)
          .map(([name]) => tile(name))
          .join("")}</div>`,
      ),
    )
    .join("");
  el.innerHTML =
    head("图标与头像", "24 单位网格，圆线端与圆转角。悬停或用 Tab 聚焦，查看每个图标在控件中的动作。点击可重新演示。") +
    part(
      "单枚回放",
      "选择图标放大查看笔画和动作时长。多笔图形按笔顺错开起点。",
      `<div class="plate studio"><div class="proof center"></div><div class="stack"><select aria-label="选择图标">${list.map(([name]) => `<option value="${name}">${name}</option>`).join("")}</select><span class="dim timing"></span><div>${Q.btn("重播", "iconPlay", "play")}</div></div></div>`,
    ) +
    part(
      "四种大小",
      "每枚图标只按用途选一种大小，没有别的数字。大小在 tokens.css 中命名，普通屏幕上线条对齐整像素。",
      `<div class="plate spread wrap">${[
        ["inline", "行内", "文字里的标记，带字的小按钮"],
        ["row", "行首", "一行的第一个图标，只有图标的小按钮"],
        ["control", "按钮", "只有图标的按钮，导航"],
        ["large", "大图标", "空白页和醒目的提示"],
      ]
        .map(
          ([size, label, use]) =>
            `<div class="stack center"><span class="line">${i("library", size)}${i("stage-active", size)}${i("search", size)}</span><b>${label} · ${QIcons.SIZES[size]} px</b><small>${use}</small><small>--icon-${size}</small></div>`,
        )
        .join("")}</div>`,
    ) +
    part(
      "笔画如何动",
      "握住的姿态会在移出时从当前帧回位，例如回形针轻转。一次性动作自行结束，例如发送箭头穿过开口。阶梯表示一次运行的步骤，斜笔表示用量，唤醒与程序图标只随实际记录出现。",
      `<div class="glyphs plate">${["attach", "send", "steps", "tokens", "wake", "process", "download", "beacon"].map(tile).join("")}</div>`,
    ) +
    part(list.length + " 枚图标", "图标和动作按名称配对。图形回到原稿，状态另外通过文字、选中底和方向表达。", groups) +
    part(
      "群图标",
      "十二种轮廓与六种低饱和配色来自同一套图形。用电脑和群的固定编号选取，跨群消息、搜索和侧栏共用。群名变化时保持图标。多台电脑有同名群时，仍需保留来源电脑的名称。",
      sample("左栏 · 20 px", `<div class="line wrap">${Array.from({ length: 6 }, (_, j) => `<span class="group-icon">${QGroupMarks.svg(j)}</span>`).join("")}</div>`),
    ) +
    part(
      "四季布偶",
      "负责人固定为林鹿。其余成员从未分配的布偶中选取，按身份保存。小于 40 px 隐藏细针脚，保留主要轮廓。悬停头像能看到表情。",
      `<div class="plate glyphs">${QAvatars.FORM_IDS.map((n) => `<div class="glyph">${av(n, 58)}<small>${QAvatars.FORMS[n].cn}</small></div>`).join("")}</div>` +
        sample(
          "实际尺寸",
          `<div class="line wrap">${[18, 24, 32, 36, 40, 56, 88].map((s) => av("mira", s)).join("")}</div>`,
        ),
    ) +
    part(
      "引擎标识",
      "沿用三个官方图形。右侧示例是成员卡里的 14 px 标识，Claude 用橙色，Codex 跟随模型名称的文字色，Antigravity 保留蓝色渐变。",
      `<div class="plate stack">${[
        ["claude", "Claude Code"],
        ["codex", "Codex"],
        ["agy", "Antigravity"],
      ]
        .map(
          ([id, label]) =>
            `<div class="line type-row">${QEngines.engineMark(id, { size: 24, mode: "color" })}${label}<span class="fill"></span><span style="color:var(--text-2)">${QEngines.engineMark(id, { size: 14, mode: "color" })}</span></div>`,
        )
        .join("")}</div>`,
    );
  const select = Q.$(".studio select", el);
  function inspect() {
    const name = select.value;
    const preview = Q.$(".proof", el);
    preview.innerHTML = i(name, "large");
    Q.$(".timing", el).textContent = Q.iconTiming(name);
    const svg = Q.$("svg", preview);
    Q.iconMotion(svg, true);
    setTimeout(() => Q.iconMotion(svg, false), 470);
  }
  select.value = "stage-done";
  inspect();
  select.onchange = inspect;
  Q.$("[data-act=iconPlay]", el).onclick = inspect;
  Q.all(".glyph[data-replay]", el).forEach(
    (b) =>
      (b.onclick = () => {
        const old = b.firstElementChild;
        old.replaceWith(old.cloneNode(true));
        const svg = b.firstElementChild;
        Q.iconMotion(svg, true);
        setTimeout(() => Q.iconMotion(svg, false), 410);
      }),
  );
};
