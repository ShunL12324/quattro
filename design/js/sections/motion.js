Q.sections.motion = (el) => {
  const { $, all, i, token, head, part, member, btn, animate } = Q;
  const frame = (label, description, layout, initial, steps) => ({ label, description, layout, initial, steps });
  const source = () =>
    Q.message(
      "mira",
      `在 MacBook 上打开了 ${btn("四季布偶.svg", "libraryDoc", "library", "ref")}。文件校验值一致，${Q.ref(105, "附件存入资料")} 已验证。`,
      "14:21",
      Q.steps(Q.runs.mira, false),
    );
  const tab = () => '<div class="work-list">' + Q.tabs("board") + '<div class="destination">' + Q.card(Q.cards[1]) + "</div></div>";
  const attachment = () => `<div class="handoff">${Q.sheet()}<span class="doc-preview">${Q.av("fox", 24)}</span></div>`;
  const scenes = [
    frame("多选、移除与撤销", "勾选三行，移除后在原处撤销。也可以先选目标，再把资料拖到上方的文件夹。", "batch", Q.organizer, [
      [180, (s) => all(".candidate", s)[0].click()],
      [460, (s) => all(".candidate", s)[1].click()],
      [740, (s) => all(".candidate", s)[2].click()],
      [1260, (s) => $("[data-act=discard]", s).click()],
      [2400, (s) => $("[data-act=unpack]", s)?.click()],
    ]),
    frame(
      "验证最后一项",
      "按钮在原位伸缩。验证通过后，勾落在环上，六段连成整圆。",
      "tasks",
      () => Q.board(true, Q.lastSet()),
      [[320, (s) => $("[data-act=verifyTask]", s).click()]],
    ),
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
      "曲线联动示例",
      "拖动曲线，数字跟着时间点变化。这里只用模拟数据演示动效。成员页展示本轮用量与运行记录。",
      "chart",
      () => Q.usageChart(Q.runs.mira),
      [
        [260, (s) => $('[data-key="1"]', s).click()],
        [
          980,
          (s) => {
            const input = $("input", s);
            input.value = 4;
            input.dispatchEvent(new Event("input", { bubbles: true }));
          },
        ],
      ],
    ),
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
      "姓名和时间留在原位。新动作替换第二行，展开后可查看同一轮的步骤与用量。",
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
    frame("切换页签", "下划线移向选择项，文字位置固定。内容沿切换方向交接。", "tabs", tab, [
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
        <div class="spread"><small>${String(j + 1).padStart(2, "0")}　/　${scenes.length}</small>${btn("播放", "replay", "play")}</div>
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
