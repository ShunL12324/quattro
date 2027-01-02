Q.sections.motion = (el) => {
  const { $, all, i, token, head, part, member, btn } = Q;
  const frame = (label, description, layout, initial, steps) => ({ label, description, layout, initial, steps });
  const source = () =>
    Q.message(
      "mira",
      `在 MacBook 上打开了 ${btn("四季布偶.svg", "libraryDoc", "", "ref")}。文件校验值一致，${Q.ref(105, "附件存入资料")} 已验证。`,
      "14:21",
      Q.steps(Q.runs.mira, false),
    );
  const tab = () => `<div class="panel-tabs-row">${Q.tabs("changes")}</div><div class="destination">${Q.content("changes")}</div>`;
  const attachment = () => `<div class="handoff">${Q.sheet()}<span class="doc-preview">${Q.av("fox", 24)}</span></div>`;
  const scenes = [
    frame("多选、移除与撤销", "勾选三行，移除后在原处撤销。也可以先选目标，再把资料拖到上方的文件夹。", "batch", Q.organizer, [
      [180, (s) => all(".candidate", s)[0].click()],
      [460, (s) => all(".candidate", s)[1].click()],
      [740, (s) => all(".candidate", s)[2].click()],
      [1260, (s) => $("[data-act=discard]", s).click()],
      [2400, (s) => $("[data-act=unpack]", s)?.click()],
    ]),
    frame("连接码", "输入 12 位字母数字。错误时从右向左清空，点「填入示例」看通过后的状态。", "pair", Q.pairing, [
      [270, (s) => Q.fill($("input", s), "J8K2")],
      [540, (s) => Q.fill($("input", s), "J8K2M5Q9")],
      [810, (s) => $("[data-act=fillCode]", s).click()],
    ]),
    frame(
      "设备切换动效",
      "操作失败后，按钮在原位变成下一步操作。这里只演示动效，已配对电脑的实际状态见远程控制。",
      "devices",
      Q.devicePicker,
      [
        [280, (s) => $('[data-act=reconnect]', s)?.click()],
        [1570, (s) => $('[data-act=devices]', s)?.click()],
        [2450, (s) => $('[data-id=studio]', s)?.click()],
      ],
    ),
    frame(
      "提交答复",
      "从可选到选中，确认按钮在原位变成提交状态。答复后收成一行，问题和答案一起保留。",
      "question",
      () => Q.decision(),
      [
        [410, (s) => $("[data-choice]", s)?.click()],
        [1220, (s) => $("[data-act=answer]", s)?.click()],
      ],
    ),
    frame(
      "消息到达",
      "新回复整行上移 4 px，同时显现。回看历史时不重复播放。",
      "reply",
      source,
      [[0, (s) => Q.arrive($(".message", s))]],
    ),
    frame(
      "附件存入资料",
      "保留原附件，存入成功时在资料行短暂显示确认标记。",
      "attachment",
      attachment,
      [
        [
          860,
          (s) => {
            const box = $(".doc-preview", s);
            box.innerHTML = i("check", "control");
            box.classList.add("ok");
            Q.iconMotion($("svg", box), true);
          },
        ],
      ],
    ),
    frame(
      "成员工作中",
      "收到新记录时，行里的当前动作就地换成新的一步。步数和用量在悬停时的小窗和成员详情里。",
      "counter",
      () => member("kai", "live"),
      [[520, Q.updateRun]],
    ),
    frame("发送消息", "新消息整行上移 12 px，同时显现。之前的消息保持原位。", "compose", () => Q.composer("typing"), [
      [160, (s) => Q.iconMotion($(".ic-send", s), true)],
      [
        340,
        (s) => {
          s.innerHTML = Q.message("boss", "@mira 远程打开也试一下。", "刚刚") + Q.composer();
          Q.arrive($(".message", s), 0, 12);
        },
      ],
    ]),
    frame("切换页签", "选中项下的线滑到新页签，宽度跟着文字。文字不动。连续切换时从当前位置接着走。", "tabs", tab, [
      [
        420,
        (s) => {
          Q.select($("[data-key=library]", s));
          const body = $(".destination", s);
          Q.swap(body, Q.content("library"));
        },
      ],
    ]),
  ];
  el.innerHTML =
    head("动效", "动作从触发处开始，结束在结果出现的地方。右上角可以减少动效，保留相同的操作和结果。") +
    part(
      "连续演示",
      "在工作中的对话里，从存入附件走到答复决定。点按或滚动可以接管演示。",
      `<div>${btn("播放完整过程", "tour", "play", "primary")}</div>`,
    ) +
    scenes
      .map(({ label, description, initial, layout }, j) =>
        part(
          label,
          description,
          `
      <div class="scene">
        <div class="spread"><small>${String(j + 1).padStart(2, "0")}　/　${scenes.length}</small>${btn("播放", "replay", "play")}</div>
        <div class="demo demo-${layout}"><div>${initial()}</div></div>
      </div>`,
        ),
      )
      .join("") +
    part(
      "时间与曲线",
      "菜单从触发处移入，收回时更快。弹窗底板立即出现，只有内容上移。折叠可随时反向。减少动效时直接显示结果。",
      `<div class="plate stack">${[
        ["touch", "按下与浮层退出"],
        ["fade", "淡入与颜色变化"],
        ["step", "选择、转向与新消息"],
        ["shift", "开合与布局变化"],
        ["spin", "进度转一圈"],
        ["ease", "到位"],
        ["flow", "往返"],
        ["exit", "退出"],
      ].map(([key, label]) => `<div class="spread"><b>${label}</b><code>--${key}　${token(key)}</code></div>`).join("")}</div>`,
    );
  all(".scene", el).forEach((stage, j) => {
    const button = $("[data-act=replay]", stage);
    const { initial, steps } = scenes[j];
    button.onclick = () => {
      const host = document.createElement("div");
      host.innerHTML = initial();
      $(".demo", stage).replaceChildren(host);
      button.innerHTML = i("retry") + "重播";
      for (const [time, run] of steps)
        setTimeout(
          () => {
            if (host.isConnected) run(host);
          },
          Q.reduced() ? 0 : time,
        );
    };
  });
};
