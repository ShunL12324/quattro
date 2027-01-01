Q.sections.components = (el) => {
  const {
    head,
    part,
    sample,
    member,
    paneState,
    waits,
    card,
    cards,
    groupRow,
    groups,
    i,
    btn,
    tool,
    toggle,
    composer,
    decision,
    message,
    steps,
    ref,
    sheet,
  } = Q;
  const pair = (...items) => `<div class="pair">${items.join("")}</div>`;
  const side = (label, body) => sample(label, `<div>${body}</div>`, "side");
  const run = { ...Q.runs.mira, steps: 187, seconds: 4474, tokens: [84010, 1196210, 50345, 11021] };
  el.innerHTML =
    head("组件与状态", "这里的控件与桌面预览共用实现。展开成员、选一条回复或按 Tab 查看焦点。切换章节即可复位。") +
    part(
      "列表计数",
      "任务分组和资料文件夹显示数量。子任务用已完成数和总数，零进度也显示。计数跟随所在行，键盘只停在整行。",
      sample("任务分组 · 资料文件夹 · 子任务", `<div class="spread wrap">
        <span class="line meta">已完成${Q.tally(123)}</span>
        <span class="line">${i("folder")}设计${Q.tally(4)}</span>
        <span class="line meta">子任务${Q.tally(0, "task-count", 3)}</span>
      </div>`),
    ) +
    part(
      "成员行",
      "姓名旁显示职责，状态与时间靠右。在应用内，点成员打开同一个详情窗口。下列例子可原位展开，方便对照工作、等待和空闲时的内容。",
      pair(
        side(
          "常态与工作中",
          member("lead") +
            member("mira", "live") +
            member("kai", "live") +
            member("iris", "live") +
            member("otto"),
        ),
        side(
          "准备、停止与失败",
          member("lead") +
            member("mira", "busy") +
            member("kai", "stopped") +
            member("otto", "error") +
            member("iris") +
            member("mira", "live", { run }),
        ),
      ),
    ) +
    part(
      "展开成员",
      "姓名下方突出当前动作。步数和本轮 token 合计随动作更新，悬停或聚焦可看精确值，尚未上报时只显示步数。当前模型与上下文始终可见，时间、计数、上下文数值和停止本轮的右边对齐。短窗口只滚动中间的历史。成员详情打开含有运行日志、用量明细和设置的页面。",
      pair(
        side("有本轮用量", member("mira", "live", { open: true, run })),
        side("只上报上下文", member("iris", "live", { open: true })),
      ),
    ) +
    part(
      "空闲与等待",
      "职责放在姓名旁。第二行写空闲时长或等待原因。没有上次结束时间时只写空闲。上下文取同一会话的上一轮，未上报时用短横线，上限未知时只显示已用量。聚焦模型行看全称和精确值。",
      pair(
        side("空闲", member("otto", "idle", { open: true })),
        side("等任务", member("iris", "idle", { open: true, waiting: waits.card })),
      ),
    ) +
    part(
      "成员等待中",
      "时钟旁显示已等多久。定时唤醒显示「8 分钟后」等剩余时间。需要你决定时，时钟和时间一起用琥珀色。悬停、聚焦或展开看原因，从展开区进入成员详情。",
      pair(
        side(
          "等待程序、任务或定时唤醒",
          member("kai", "idle", { waiting: waits.process }) +
            member("otto", "idle", { waiting: waits.card }) +
            member("iris", "idle", { waiting: waits.wakeup }),
        ),
        side(
          "等负责人审核或待你决定",
          member("mira", "idle", { waiting: waits.review }) +
            member("lead", "idle", { waiting: waits.boss }),
        ),
      ),
    ) +
    part(
      "任务卡",
      "每行 32 px，标题单行截尾，进度、依赖和负责人头像靠右。仅列出未完成子任务，左侧对齐父任务标题。分组标题只留本组数量和箭头，悬停或聚焦显示全组任务的总进度。待决定属于负责人发出的请求，受阻只说明任务状态。悬停或聚焦看编号与完整标题，点开查看正文与全部子任务。",
      pair(
        side(
          "待开始 · 进行中 · 已完成",
          `<div class="stack">${[cards[0], cards[1], cards[4]].map(card).join("")}</div>`,
        ),
        side(
          "受阻 · 待你决定 · 长标题",
          `<div class="stack">${card(cards[3])}${card([111, "同名附件的处理方式", "lead", 1, "待你决定"])}${card([112, "在离线电脑恢复连接之后重新读取本机、远端与知识库的文件修改时间，并提示用户选择需要保留的内容", "otto", 0])}</div>`,
        ),
      ),
    ) +
    part(
      "任务进度",
      "分组行不放进度环，全部完成时就地画出对勾。独立展示进度时，任务少则分段显示。超过 11 项后用平头留出间隙，超过 24 项后按比例画一段连续弧。",
      sample(
        "圆头分段 · 平头分段 · 连续弧",
        `<div class="spread wrap">${[[6, 2], [12, 5], [24, 16], [87, 63]]
          .map(([total, done]) => `<div class="line">${Q.ring(total, done)}<small>${done} / ${total}</small></div>`)
          .join("")}</div>`,
      ),
    ) +
    part(
      "侧栏项目行",
      "项目图标随项目的固定编号分配，改名和重新排序时保持原样。窄栏、项目标题、搜索和跨项目消息共用，跨项目消息加链接角标。32 px 行高。当前项目用明亮名称和柔和底色标记，悬停只变底色。普通未读用灰色数字。提到你的 @ 和待决定用琥珀色，收起左栏时显示琥珀圆点。项目名截尾，悬停看全名。",
      pair(
        side(
          "本机",
          groups
            .slice(0, 3)
            .map((g, j) => groupRow(g, j === 0))
            .join(""),
        ),
        side(
          "远程与待决定",
          `<div class="line meta">${i("link", 14)}工作室的 MacBook</div>${groupRow(["周末读书会", "决定"])}${groupRow(["周会资料与版本发布记录", "决定 2"])}`,
        ),
      ),
    ) +
    part(
      "消息与步骤",
      "头像 36 px，正文 14/22。任务用 12 px 浅底标签，保留编号，标题最多约 20 个字，悬停或聚焦看全名。回复摘要与运行步骤各自占一行。职责、时间和操作随悬停或焦点出现，最后一条自己发的消息保留已读。阶梯表示运行步骤，进行中亮度轮换，完成后静止。附件用纯色底。展开步骤时只滚动到足以看见新内容的位置，已在视野里时不动。步数只显示一次，有文件改动时另列文件数。",
      sample(
        "回复、代码、附件与已读",
        `<div class="stack">${message("iris", `已整理到 ${ref()}，原文件名是 <code>四季布偶.svg</code>。`, "14:17", sheet())}${Q.system("Mira 将附件存入知识库", "file")}${message("boss", "@mira 验证一下旧版本。")}${message("mira", "正在检查两个版本的内容。", "14:28", steps())}</div>`,
      ),
    ) +
    part(
      "项目动态",
      "图标对齐正文起点，说明用 12 px 三级灰，最多一行。悬停、键盘聚焦或点按看全文。相邻的普通动态按日期分组收起，失败单独显示并保留操作。日期分隔、消息和失败会中断分组。",
      sample("唤醒、连续动态与失败", `<div class="stack">${Q.system("kai 继续 #103", "clock", "定时唤醒 · 复查资料版本。")}
        ${Q.events([["lead 邀请 otto 加入项目", "recruit"], ["iris 更新了知识库「尺寸说明」", "file"], ["mira 等待的任务 #103 已完成", "tasks"]])}
        ${Q.system("kai", "warning", "kai 本轮失败 · 连接中断。", true)}</div>`),
    ) +
    part(
      "输入框",
      "12 px 圆角，12 px 内缩。附件和回复在上方，工具行高度 32 px。输入 @ 筛选成员，名字不分大小写。用方向键选人，Enter 确认。收起列表后 Enter 发送，Shift + Enter 换行。本机粘贴文件时插入路径。截图、附件按钮和远程传送使用附件。这里只展示示例，不访问剪贴板文件。",
      ["empty", "typing", "multi", "path", "attached", "mention", "sending", "disabled", "error"]
        .map((key, j) =>
          sample(
            [
              "空白",
              "输入中",
              "多行",
              "粘贴本机文件 · 路径文字",
              "有附件",
              "提及菜单",
              "发送中",
              "连接中断",
              "发送失败 · 保留草稿",
            ][j],
            composer(key),
          ),
        )
        .join(""),
    ) +
    part(
      "决定卡",
      "问题下方直接显示短说明。选项单列排列，单选标记和字母在左，「推荐」紧跟选项文字。也可以直接输入回复。输入会取消已选项，改选时会清空文字。点击「确认答复」或在输入时按 Ctrl / ⌘ + Enter 提交，Enter 换行。答复后问题与答案同列一行，展开可回看完整内容。",
      sample("等待答复", decision()) +
        sample("没有预设选项", decision("open", 2)) +
        sample("已答复", decision("answered", 0, "只保留最新的一份，旧版移到归档。")),
    ) +
    part(
      "列表状态",
      "三种状态沿列表正文的左边缘排列。加载提示稍后出现，快速读完就不闪。失败时说明原因，保留可复制的错误信息。",
      sample("正在读取", paneState("正在读取任务…", "loading")) +
        sample("空列表", paneState("暂无任务")) +
        sample("读取失败", paneState("无法读取任务", "failed", "与后台的连接已断开。")),
    ) +
    part(
      "基础控件",
      "用底色区分按钮与输入框。按下只改变色调，按钮、图标和列表行保持原位和原尺寸。键盘焦点沿控件画出轮廓。",
      sample(
        "32 px · 默认、悬停、按下、禁用、主要、幽灵、危险",
        `<div class="line wrap">${["", "hover", "pressed", ""].map((c, j) => btn("新建", "sample", "plus", c, j === 3 ? "disabled" : "")).join("")}${btn("保存", "sample", "check", "primary")}${btn("取消", "sample", "", "ghost")}${btn("删除", "sample", "trash", "danger")}</div>`,
      ) +
        sample(
          "26 px · 紧凑工具",
          `<div class="line wrap">${btn("恢复", "sample", "retry", "mini")}${tool("edit", "编辑", "sample", "mini")}${tool("trash", "删除", "sample", "mini")}${btn("保存中", "sample", "clock", "mini", "disabled")}</div>`,
        ) +
        sample(
          "单行和多行输入",
          `<div class="stack"><input class="input" aria-label="项目名" value="Quattro">
            <input class="input" aria-label="重复的名称" value="已存在的名称" aria-invalid="true">
            <textarea class="input" aria-label="自定义提示" rows="2" placeholder="自定义提示"></textarea></div>`,
        ) +
        side("右栏页签 · 选中面覆盖整个按钮，左右键切换", `<div class="work-list">${Q.tabs("board")}</div>`) +
        pair(
          sample("分段 · 左右键切换", Q.seg([["a", "对比"], ["b", "修改前"], ["c", "修改后"]], "a", "select", "内容")),
          sample("下拉 · 方向键定位，回车确认", Q.choice("语言", [
            { id: "system", name: "跟随系统", tag: "简体中文", note: true },
            { id: "zh", name: "简体中文" },
            { id: "en", name: "English" },
          ], "system")),
        ) +
        pair(
          sample("即时偏好", `<div class="spread">减少动效 ${toggle("减少动效", false)}</div>`),
          sample("多选 · 勾选后再操作", `<button class="line" role="checkbox" aria-checked="true" data-act="toggle">
            <span class="tick" aria-hidden="true">${i("check", 14)}</span>协作约定.md</button>`),
        ) +
        pair(
          sample("危险确认", `<div class="confirm stack"><div class="line modal-title-lead"><span class="danger-sign center">${i("warning", 20)}</span><h2>移出成员？</h2></div><p>成员将停止接收新消息，已有记录保留。</p><div class="form-foot">${btn("取消", "sample", "", "ghost")}${btn("移出", "sample", "", "danger")}</div></div>`),
          sample("通知与提示", `<div class="stack">
            <div class="notice good" role="status">${i("done", 16)}<span class="fill">已保存更改</span></div>
            <div class="notice warn" role="status">${i("warning", 16)}<span class="fill">连接不稳定，已保留草稿</span></div>
            <div class="notice bad" role="status">${i("error", 16)}<span class="fill">无法打开文件</span></div>
            <div class="line wrap"><span class="tooltip">搜索${Q.keycap("K", true)}</span><span class="line">接力上限${Q.help("接力上限", "你不在时，成员之间连续唤醒的次数。")}</span></div>
          </div>`),
        ) +
        sample("操作菜单与子菜单",
          `<div class="spread"><span class="meta">含字母快捷键与级联子菜单</span>
          <div>${Q.actions("演示操作", [["复制", "sample", "copy", "C"], ["编辑", "sample", "edit", "E"], ["删除", "deleteSample", "trash", "D"]])}</div></div>`,
        ),
    );
};
