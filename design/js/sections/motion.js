Q.sections.motion = (el) => {
  const { $, all, i, token, head, part, member, btn, animate } = Q;
  const frame = (label, description, layout, initial, steps) => ({ label, description, layout, initial, steps });
  const source = () =>
    Q.message(
      "mira",
      `在 MacBook 上打开了 ${btn("四季布偶.svg", "libraryDoc", "library", "ref")}。文件校验值一致，原来的附件也还在。`,
      "14:21",
      Q.steps(Q.runs.mira, false),
    );
  const tab = () => Q.tabs("board") + '<div class="destination">' + Q.card(Q.cards[1]) + "</div>";
  const attachment = () => `<div class="handoff">${Q.sheet()}<span class="doc-preview">${Q.av("fox", 28)}</span></div>`;
  const scenes = [
    frame(
      "任务完成",
      "点最后一项的圆环。确认勾选后，行收拢，勾飞入右上角的新一段。进度和两个分组的计数在落点一起更新。",
      "tasks",
      () => Q.board(),
      [[400, (s) => $(".subtasks [data-act=complete]", s)?.click()]],
    ),
    frame(
      "提交答复",
      "从可选到选中，确认按钮在原位变成提交状态。成功后等 300 ms，再将整张卡收成一行答复。",
      "question",
      () => Q.decision(),
      [
        [410, (s) => $("[data-choice]", s)?.click()],
        [1220, (s) => $("[data-act=answer]", s)?.click()],
      ],
    ),
    frame(
      "消息到达",
      "发言者先出现，按词组逐段显现正文。引用占据最终宽度，步骤最后出现。回看历史时不改变阅读位置。",
      "reply",
      source,
      [[0, (s) => Q.streamText($(".message", s))]],
    ),
    frame(
      "附件存入资料",
      "保留原附件。缩略图走过两个位置的实际距离，缩小到资料行的图标，再落下确认标记。",
      "attachment",
      attachment,
      [
        [320, (s) => Q.carry($(".cast", s), $(".doc-preview", s))],
        [
          860,
          (s) => {
            const box = $(".doc-preview", s);
            box.innerHTML = i("check", 18);
            box.classList.add("ok");
            Q.iconMotion($("svg", box), true);
          },
        ],
      ],
    ),
    frame(
      "成员工作中",
      "名字固定，只翻动变化的数字。来自同一轮的步数、用量、当前动作同时更新。",
      "counter",
      () => member("kai", "live"),
      [[520, Q.updateRun]],
    ),
    frame(
      "展开与收起",
      "概要行固定，下面的成员让出位置。再次点按可以从当前高度反向收起。",
      "expand",
      () => member("mira", "live") + member("kai"),
      [
        [220, (s) => $(".member-summary", s).click()],
        [2480, (s) => $(".member-summary", s).click()],
      ],
    ),
    frame("发送消息", "箭头向上，消息从输入框上方落位。回执跟在气泡后出现。", "compose", () => Q.composer("typing"), [
      [160, (s) => Q.iconMotion($(".ic-send", s), true)],
      [
        340,
        (s) => {
          s.innerHTML = Q.message("boss", "@mira 远程打开也试一下。", "刚刚") + Q.composer();
          animate(
            $(".text", s),
            [
              { opacity: 0, translate: "0 10px" },
              { opacity: 1, translate: "none" },
            ],
            "step",
            "settle",
          );
          animate($(".receipt", s), [{ opacity: 0 }, { opacity: 1 }], "fade", "ease", parseFloat(token("beat")));
        },
      ],
    ]),
    frame("切换页签", "底色移向选择项，图形和字不动。内容从侧面进入 10 px。", "tabs", tab, [
      [
        420,
        (s) => {
          Q.select($("[data-key=library]", s));
          const body = $(".destination", s);
          body.innerHTML = Q.content("library");
          animate(body, [
            { opacity: 0, translate: "10px 0" },
            { opacity: 1, translate: "none" },
          ]);
        },
      ],
    ]),
  ];
  el.innerHTML =
    head("动效", "动作从触发处开始，结束在结果出现的地方。右上角可以减少动效，保留相同的操作和结果。") +
    part(
      "连续演示",
      "在工作中的群聊里，从存入附件走到答复决定。点按或滚动可以接管演示。",
      `<div>${btn("播放完整过程", "tour", "play", "primary")}</div>`,
    ) +
    scenes
      .map(({ label, description, initial, layout }, j) =>
        part(
          label,
          description,
          `
      <div class="scene">
        <div class="spread"><small>0${j + 1}　/　0${scenes.length}</small>${btn("播放", "replay", "play")}</div>
        <div class="demo demo-${layout}"><div>${initial()}</div></div>
      </div>`,
        ),
      )
      .join("") +
    part(
      "时间与曲线",
      "手势与轻触快速响应。开合用 flow，位移用 ease，开关和气泡用 settle。跨面板飞行 520 ms，图标的各笔依次跟随。",
      `<div class="plate stack">${["touch", "fade", "step", "shift", "beat", "ease", "flow", "settle"].map((key, j) => `<div class="spread"><b>${["触碰", "淡入淡出", "操作", "布局调整", "跟随间隔", "到位", "开合", "轻回弹"][j]}</b><code>${key}　${token(key)}</code></div>`).join("")}</div>`,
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
