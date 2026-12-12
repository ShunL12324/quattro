/* Use the desktop renderers on a short timeline. Each replay owns its stage. */
Q.sections.motion = (el) => {
  const { $, all, head, part, btn, member, animate, message, composer, steps, decision, card, i } = Q;
  const memberRun = {
    ...Q.runs.mira,
    steps: 25,
    tokens: [14320, 158610, 8670, 4260],
    recent: [["search", "查看", "attachments.ts"]],
  };
  const live = '<div class="typing-avs line dim">' + Q.av("kai", 32) + "kai 正在输入…</div>";
  const task = card([105, "附件一键存入群资料", "mira", 1]);
  const lead = (icon, text) => `<div class="line section-title">${i(icon)}${text}</div>`;
  const scenes = [
    [
      "成员开始工作",
      "名字和头像固定。动作落位后再显示数字，下一步只更新发生变化的部分。结束后回到一行。",
      () => member("mira"),
      [
        [
          150,
          (s) => {
            s.innerHTML = member("mira", "live", false, memberRun);
            animate($(".action", s), [
              { opacity: 0, translate: "0 -4px" },
              { opacity: 1, translate: "none" },
            ]);
            animate($(".metrics", s), [{ opacity: 0 }, { opacity: 1 }], "step", "ease", 45);
          },
        ],
        [
          1250,
          (s) => {
            s.innerHTML = member("mira", "live");
            all(".action,.metrics b", s).forEach((item, j) =>
              animate(
                item,
                [
                  { opacity: 0, translate: "0 4px" },
                  { opacity: 1, translate: "none" },
                ],
                "step",
                "ease",
                j * 45,
              ),
            );
          },
        ],
        [
          2800,
          (s) => {
            s.innerHTML = member("mira");
            animate($(".dim", s), [{ opacity: 0 }, { opacity: 1 }]);
          },
        ],
      ],
    ],
    [
      "发送消息",
      "箭头向上，气泡从输入框上方落位。回执晚 45 ms 进入。",
      () => composer("typing"),
      [
        [150, (s) => Q.iconMotion($(".ic-send", s), true)],
        [
          320,
          (s) => {
            s.innerHTML = message("boss", "@mira 远程打开也试一下。", "刚刚") + composer();
            animate(
              $(".text", s),
              [
                { opacity: 0, transform: "translateY(10px)" },
                { opacity: 1, transform: "none" },
              ],
              "step",
              "settle",
            );
            animate($(".receipt", s), [{ opacity: 0 }, { opacity: 1 }], "fade", "ease", 45);
          },
        ],
      ],
    ],
    [
      "消息到达",
      "正在输入的头像留在原位，正文先出现，步骤稍后跟上。看历史时保持阅读位置。",
      () => '<div class="line dim">' + Q.av("kai", 32) + "kai</div>",
      [
        [100, (s) => (s.innerHTML = live)],
        [
          1150,
          (s) => {
            s.innerHTML = message("kai", "恢复后两台电脑都收到了新版本。", "14:29", steps(Q.runs.kai, false));
            animate($(".message-in", s), [
              { opacity: 0, translate: "0 5px" },
              { opacity: 1, translate: "none" },
            ]);
            animate($(".steps", s), [{ opacity: 0 }, { opacity: 1 }], "fade", "ease", 45);
          },
        ],
      ],
    ],
    [
      "任务完成",
      "卡片沿两组之间的真实距离移动。位置稳定后，阶段图标再写出对勾。",
      () => lead("stage-active", "进行中") + task + lead("stage-done", "已完成"),
      [
        [
          400,
          (s) => {
            const y = $(".task-card", s).getBoundingClientRect().top;
            s.innerHTML =
              lead("stage-active", "进行中") +
              lead("stage-done", "已完成") +
              card([105, "附件一键存入群资料", "mira", 2]);
            const item = $(".task-card", s),
              dy = y - item.getBoundingClientRect().top;
            animate(item, [{ translate: `0 ${dy}px` }, { translate: "none" }], "shift", "flow");
            animate(
              all(".section-title", s)[1],
              [{ translate: `0 ${item.offsetHeight}px` }, { translate: "none" }],
              "shift",
              "flow",
            );
          },
        ],
        [740, (s) => Q.iconMotion($(".task-card .ic-stage-done", s), true)],
      ],
    ],
    [
      "打开成员详情",
      "在原行下展开，周围内容让位。再次点按可中途反转。",
      () => member("mira", "live") + member("kai"),
      [
        [200, (s) => $(".member-summary", s).click()],
        [2400, (s) => $(".member-summary", s).click()],
      ],
    ],
    [
      "发起与答复",
      "问题进入时先出现说明。选择后出现确认按钮，确认后保留答案，移除提示色。",
      () => decision(),
      [
        [
          80,
          (s) =>
            animate($(".decision", s), [
              { opacity: 0, translate: "0 8px" },
              { opacity: 1, translate: "none" },
            ]),
        ],
        [900, (s) => $("[data-choice]", s).click()],
        [2050, (s) => $("[data-act=answer]", s)?.click()],
      ],
    ],
    [
      "切换页签",
      "选中底色先滑动，内容从右侧 10 px 处进入。快速跨过多个页签时保持文字与图形对齐。",
      () => Q.tabs("board") + '<div class="destination">' + task + "</div>",
      [
        [
          500,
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
      ],
    ],
  ];
  el.innerHTML =
    head("动效", "短动作跟手，长动作说明去向。逐项播放，或直接操作示例。右上角可以减少动效，保留全部状态变化。") +
    part(
      "时间与曲线",
      "悬停和按压在 100 ms 内反馈。切换主题只变色。位移动画使用 ease，面板和折叠使用 flow，开关和气泡使用 settle。图标的各笔可错开，单次动作约 240 至 410 ms。",
      `<div class="plate stack">${["touch", "fade", "step", "shift", "beat", "ease", "flow", "settle"].map((key, j) => `<div class="spread"><span>${["触碰", "淡入淡出", "操作", "布局调整", "跟随间隔", "到位", "开合", "轻回弹"][j]}</span><code>${key}　${Q.token(key)}</code></div>`).join("")}</div>`,
    ) +
    scenes
      .map(([name, desc, initial], j) =>
        part(
          name,
          desc,
          `<div class="plate scene">
      <div class="spread"><small>${j + 1} / ${scenes.length}</small>${btn("播放", "replay", "play")}</div>
      <div class="demo demo-${j}">${initial()}</div></div>`,
        ),
      )
      .join("");
  all(".scene", el).forEach((figure, j) => {
    const button = $("[data-act=replay]", figure);
    button.onclick = () => {
      const stage = $(".demo", figure),
        [, , initial, timeline] = scenes[j];
      const host = document.createElement("div");
      host.innerHTML = initial();
      stage.replaceChildren(host);
      button.innerHTML = i("retry") + "重新播放";
      for (const [at, frame] of timeline)
        setTimeout(() => {
          if (host.isConnected) frame(host);
        }, at);
    };
  });
};
