# 第 2 轮体验报告评审（Carbon）

## S1 找不到"改动"入口
结论: 做
理由: 4/10 用户命中，且包含本轮唯一的“严重”问题（t02），直接决定能否达成停止条件。第 1 轮已把变更与快照能力做好（t10 打开后评价“流程让人放心”），但最后一步可发现性断了：`GroupHeader.tsx` 里紧挨着带文字的“对话 / 看板”分段控件，右侧“改动”却只是一个无文字的 16px 分支图标（`.icon-btn`），非开发背景用户（如产品经理 t02）不认识 git 分支符号，键盘命令面板（`Palette.tsx`）里也没有“改动”入口。同时 t10 指出的三处面板内摩擦在代码中全部属实：（1）`ChangesSheet.tsx` 用单字 `改/新/删/移` 表意含糊；（2）单仓库有未提交文件时，“最近几轮改了”（快照）与仓库区上下紧挨着把同一个 `app.js` 列两遍，且仓库区缺少“未提交”小标题说明两者区别；（3）`.sheet` 以 `position: absolute; right: 0; width: min(560px, 100%)` 叠在 `.shell` 上，不仅压住 300px 右侧栏，还额外遮住对话区右半边约 260px，导致用户无法一边对照 lead 的汇报一边核对 diff。改动集中在顶栏按钮与 `ChangesSheet` 布局，成本低、收益极高。
改法:
1. `apps/gui/src/app/GroupHeader.tsx` + `Palette.tsx`：将无文字的分支 `.icon-btn` 改为安静的带字按钮（`btn btn--sm btn--ghost`，`<Icon name="branch" size={14} /> 改动`，当存在未提交或本轮变更文件时附中性灰计数胶囊 `<span className="count">{n}</span>`，不用琥珀色）；在 `Palette.tsx`（`⌘/Ctrl+K`）补上“查看改动”命令项。
2. `apps/gui/src/features/changes/ChangesSheet.tsx` + `changes.css`：将 `STATUS` 改为明确的双字文案（`{ M: "修改", A: "新增", D: "删除", R: "重命名", "?": "新增", U: "冲突" }`，`.chg` 宽调为 `36px`）；当目录是 git 仓库（`roots.length > 0`）时，优先展示当前仓库的“未提交改动 / 未合入分支 / 最近提交”，把“按轮次记录”收进 `<details>` 折叠区（非 git 目录仍默认展开），避免同一文件上下重复出现；桌面端（`inTauri`）在面板顶栏常驻一个“打开目录”幽灵按钮（定位到 `cwd`），方便不懂代码的用户直接打开 `about.html` 等产物。
3. `apps/gui/src/app/App.tsx` + `shell.css`：`openChanges` 打开时让 `ChangesSheet` 作为 `.shell` 右侧并排栏渲染（如 `clamp(340px, 34vw, 440px)`，临时替代 `.panel-col` 而非绝对定位压在画布上），使左侧对话自动收窄重排、一行字都不被遮挡，可左右对照阅读。

## S2 看板空状态的文字横跨三列，压在列缝上
结论: 做
理由: 4/10 用户命中（t02 t06 t07 t08），多人第一眼以为布局渲染坏了（t08：“读起来像是画面出了错”）。核查 `Board.tsx` 与 `board.css:302`：空看板同时渲染了三列到底的深色凹槽（`--surface-sunken`）和两条较亮的列间距（`gap: 12px`），然后把 `.board-hint` 用 `position: absolute; inset: 0` 裸字直接铺在两条竖缝上，文字跨过明暗交界自然显得像错位。纯样式/结构微调，几行代码即可解决。
改法: `apps/gui/src/features/board/Board.tsx` + `board.css`：当 `!cards.length` 时，保留顶部三列标题（`01 待开始 0` / `02 进行中 0` / `03 已完成 0`）让用户看清三阶段结构，下方合并为一个跨三列（`grid-column: 1 / -1`）的统一凹槽容器居中放置空状态说明，彻底消除列缝穿过文字的问题。

## S3 决定和回复的排版：选项挤成一段，换行丢失
结论: 做
理由: 3/10 用户命中（t04 t10，t01 相关），直接影响核心的老板拍板阅读与完成汇报体验。核查代码定位到三处确定性实现缺陷：（1）第 1 轮给右栏 `.needs-text` 加了 `white-space: pre-wrap`，但 `Panel.tsx:89` 仍调用 `previewText(m, false)`（`format.ts:45`），该函数先删掉代码块再执行 `.replace(/\s+/g, " ")` 把所有换行全压成了空格，导致 `pre-wrap` 完全失效，A/B/C 选项被挤成一整段；（2）`Markdown.tsx` 只启用了 `remarkGfm` 未保留软换行，LLM 习惯用单换行写 `A. …\nB. …`、`原来：…\n现在：…` 或在列表末尾紧跟 `验证：…`（CommonMark 会把单换行合并为空格，并把列表后未空行的段落当作最后一个 `<li>` 的惰性续行吞进去）；（3）`chat.css:98` 的 `.msg--needs` 总垂直高度比普通 `.msg` 多出 10px（`44px` vs `34px`），且把预留给悬停操作栏的 `30px` 底内边距包进了琥珀底色框内部，造成底留白偏大、答复后整块消息上跳 10px（t04）。至于决定同时出现在对话流（留上下文）与右栏（防滚走漏看），属于合理的核心设计，维持现状。
改法:
1. `apps/gui/src/features/chat/Markdown.tsx`：在 `tokenize()` 中对代码块（```` ``` ````）以外的普通单换行做软换行保留（如列表项后紧跟非列表行时补空行结束列表，其余单换行转为硬换行 `  \n`），使选项、对照行和段落自然分行。
2. `apps/gui/src/features/panel/Panel.tsx`：右栏 `.needs-text` 不再用 `previewText(m, false)` 压平文本，改为渲染 `<MarkdownBody text={m.text.replace(/^@boss\b\s*/, "")} names={names} cards={cards} />`，与对话区保持一致的分行与行内代码排版。
3. `apps/gui/src/features/chat/chat.css`：将 `.msg--needs` 的 `margin: 2px 16px; padding: 10px 12px 30px;` 调整为 `margin: 0 16px 16px; padding: 8px 12px 10px;`（并同步 `.msg--needs .msg-main > .msg-actions { top: calc(100% + 11px); }`），使悬停操作栏留在高亮框外、答复前后总高度严格一致不跳动。

## S4 等待时的进度文字看不懂、看不出要等多久
结论: 做
理由: 2/10 实际观察等待过程的用户（t09 t10）均命中（另 t06 截图也出现了 `lead 运行 printf …`）。遵循“默认安静、看进展不看过程”的原则，聊天输入框上方不应向非开发用户暴露 `运行 git ls-files | head -100 && echo --- &&…` 这类原始 shell 管道。根因在 `apps/gui/src/lib/format.ts` 的 `activityLabel`：它把 `Read`/`Edit` 翻译成了“读/改 文件”，却对除 `quattro` 以外的所有 `Bash`/`shell` 命令原样拼接 `运行 ${clip(cmd)}`。至于“还要等多久”，Agent 推理耗时无法诚实预估，不应做假进度条或假倒计时；把底层命令翻译成一眼能懂的动作短语即可消除焦虑，完整命令保留在成员页“最近运行”里备查。成本极低。
改法: `apps/gui/src/lib/format.ts`（`activityLabel`）：对 `bash`/`shell`/`powershell` 常见命令归类为人话短语——只读探查（`ls`/`find`/`rg`/`grep`/`cat`/`head`/`git status|diff|log|ls-files` 等）显示“在查看项目文件”，测试命令（`pytest`/`vitest`/`jest`/`cargo|npm|pnpm|go test` 等）显示“在运行测试”，构建校验（`build`/`check`/`clippy`/`lint`/`tsc`）显示“在构建检查”，git 写操作（`add`/`commit`/`merge`/`worktree`）显示“在整理分支与提交”，`quattro recruit|dismiss` 显示“在调配成员”，其余脚本仅提取首命令或脚本文件名（如 `在运行 hello.py`），不再把管道符、`&&` 和参数串直接刷上界面。

## S5 新建群弹窗：路径输入框太窄、对选项没有说明
结论: 做
理由: 6/10 用户命中（t01 t05 t06 t08 t09 t10）。拆开看四点：（1）长路径只露末尾（5/10）：第 1 轮只给 `Field.tsx` 加了 `title` 悬停全文，漏掉了 `NewGroup.tsx` 里的原生 `<input>`，且输入框聚焦在末尾时看不到路径前缀；（2）文件读写预期不明（t10）：`GroupSettings.tsx` 的工作目录有说明，但首次建立信任的 `NewGroup.tsx` 反而没有任何说明；不建议加“每次改文件前弹窗审批”开关（违背默认安静与自主协作架构，且 `lead.md` 已规定有风险/偏好分歧先 `quattro ask`），补一句如实说明即可；（3）负责人选项无默认提示（t01 t06）：用户不知道不改行不行、“推理强度”是什么，加半句“保持默认即可”零成本解惑；（4）“取消”丢草稿（t07，1/10）：第 1 轮 R12 已明确决定不做，维持原判。
改法:
1. `apps/gui/src/app/NewGroup.tsx`：给工作目录 `<input>` 补上 `title={cwd || undefined}`，并在输入框下方加一行安静的 `.help` 说明：`团队会读写这个目录里的文件；拿不准的改动会先问你，也可在对话里说“先看别改”`（当 `cwd` 较长被截断时，可在聚焦/填充后用多行小字或 `title` 完整回显路径）。
2. `apps/gui/src/app/NewGroup.tsx` + `features/members/setup.tsx`：将“负责人”分组右侧提示改为 `接收消息、拆任务 · 保持默认即可开始`；给“推理强度”标签或右侧补短提示 `越高越仔细，默认即可`。取消不保留草稿维持不做。

## S6 群设置：说明仍看不懂，占地方
结论: 做
理由: 3/10 直接命中（t02 t06 t09），另 t03 因群设置底部常驻“自定义提示”`<textarea>` 而误输入。核查 `Panel.tsx` 与 `GroupSettings.tsx` 发现两个问题：（1）文案“成员间接力上限 · 连续互相叫醒几次”仍是内部调度器隐喻，新用户不知道成员是“休眠—唤醒”模型；（2）信息架构重复且占空间：右侧栏顶部“成员”格点开 `lead` 已经是完整的负责人配置页（`MemberPage`），但侧栏底部“群设置”又把 `lead` 的引擎、模型、推理强度、自定义提示整套表单原样平铺了一遍，导致低频设置占掉主界面侧栏大半高度，在 1024×700 下被窗口下沿腰斩（t09），还多出一个容易误触的文本框（t03）。收起低频设置并去重成本很小，界面立刻清爽。
改法:
1. `apps/gui/src/features/panel/Panel.tsx` + `GroupSettings.tsx` + `panel.css`：将“群设置”改为默认收起的 `<details id="group-settings">` 折叠区（命令面板 `openSettings()` 执行时自动设 `open = true` 并滚入视野）；从 `GroupSettings` 中移除与 `MemberPage` 重复的 `lead` 四项表单（`MemberConfigRows`），仅保留一行安静跳转按钮 `调整负责人（lead）设置 →`（点击进入 `MemberPage`）。（注：1024 窄窗口自动收起整列侧栏仍归入“以后”，但折叠群设置后侧栏不再纵向溢出被截断。）
2. `apps/gui/src/features/panel/GroupSettings.tsx`：将“成员间接力上限”改名为更直白的 `自动协作步数上限`，说明改为 `你发话后，团队最多连续自动推进多少步；到达上限会暂停等你说话`。

## S7 出错之后看不到状态和下一步
结论: 不做
理由: 2/10 提及（t05 t07，均为轻微），但核查场景与代码后确认均不应在聊天里增加报错控件：（1）t07 是让 lead“故意写一个失败测试再修好”，子命令返回非 0 属于正常 TDD 过程，轮次本身成功完成（第 1 轮 R5 已明确：把单条子命令非 0 渲染成错误态会违背“默认安静”并造成大量误报）；（2）t05 是测试机 Codex 环境未配好导致临时助手启动失败，而 lead 已经按分流职责自动换人重做并交付了全部结果——无需老板介入的内部恢复本就不该打断老板。真正未恢复的轮次失败目前已有红色 `.event--danger` 中文通知、成员格红点 `.err-dot` 以及成员页的“重试”和可读步骤日志（`RunLog`）。

## S8 当前所在的群在侧栏也显示橙色数字，像未读
结论: 不做
理由: 仅 1/10（t04，轻微）命中，属于首次把琥珀色计数误读成“未读消息数”。按老板已定的视觉规则，“中性灰为主，琥珀色仅代表需要老板拍板”：`Rail.tsx` 中普通未读圆点（`unread`）和普通 `@boss` 角标（`mentioned`）在当前群都会隐藏，唯独琥珀色数字 `waiting` 代表“这个群还有几件待你决定的事未答复”（待办计数而非未读计数，答复后立即清零）。如果在当前群隐藏该角标，一旦用户切到“看板”或“成员”视图（此时右侧栏不渲染、`GroupHeader` 的侧栏按钮也不显示角标），当前群有待决定事项时全屏将没有任何琥珀色提醒；切换群时角标还会反复消失又出现，反而更令人困惑。

## S9 键盘 Tab 时看不到焦点在哪
结论: 做
理由: 虽仅全键盘用户 t08（1/10）命中，但对键盘可用性是严重阻塞，且核查代码找到了三处确切的焦点丢失/被裁切 bug：（1）t08 通过 `⌘K` 选“看板”回车时，`Palette.tsx` 关闭 `<dialog>` 的同一帧 `ChatView` 被卸载，原聚焦元素 `.composer-textarea` 从 DOM 移除，浏览器把焦点丢回 `<body>`，按 `Tab` 才会从左上角重新起步；（2）`shell.css:175` 的 `.rail-list` 设了 `overflow-y: auto` 且 `padding: 0`，把 `.rail-item:focus-visible` 外扩 `4px` 的 `box-shadow: var(--focus-ring)` 左右两侧直接裁掉了；（3）`focus.css` 漏掉了 `.changes-file` 与 `summary`，`.seg button` 未清除原生 `outline`，且 `App.tsx:122` 在 `openChanges` 打开时未给 `.panel-col` 加 `inert`，导致 `Tab` 会落进被遮盖的右侧栏控件里。几行 CSS 与焦点兜底即可彻底修好，不影响鼠标视觉。
改法:
1. `apps/gui/src/app/shell.css`：给 `.rail-list` 增加 `padding: 4px; margin: -4px;`，防止 `overflow-y: auto` 裁切 `.rail-item:focus-visible` 的 `4px` 焦点环。
2. `apps/gui/src/styles/focus.css` + `controls.css`：将 `.changes-file`、`.changes-recent summary`、`.panel-set > summary` 加入 `:focus-visible` 焦点环列表；给 `.seg button:focus` 加 `outline: 0`，统一由 `.seg:has(button:focus-visible)` 绘制圆角焦点框。
3. `apps/gui/src/app/App.tsx` + `GroupHeader.tsx`：若 `ChangesSheet` 仍可能覆盖侧栏，给 `.panel-col` 补上 `inert={!panelOpen || openCard !== null || openChanges}`；当切换到 `board` 视图且焦点落在 `document.body` 时（如从命令面板跳转），自动聚焦首张任务卡或顶栏“看板”按钮，保证焦点始终可见。

## S10 diff 里长行看不全
结论: 做
理由: 虽仅 t10（1/10，轻微）点进长行 diff 发现，但核查 CSS 确认这是 100% 必现的网格溢出裁切 bug：`board.css:180` 的 `.sheet-body` 使用 `display: grid; overflow: hidden;` 却未声明 `grid-template-columns: minmax(0, 1fr)`，而 `changes.css:14` 的 `.changes-body` 只改了 `overflow-y: auto`（`overflow-x` 仍继承 `hidden`）。由于 Grid 子项默认 `min-width: auto`，`<pre class="diff">` 被最长代码行直接撑宽到超出抽屉宽度——自身 `overflow: auto` 根本不会触发横向滚动条，超出部分被父容器 `overflow-x: hidden` 硬生生截断。3 行 CSS 即可修好。
改法: `apps/gui/src/features/board/board.css` + `features/changes/changes.css`：给 `.sheet-body` 加上 `grid-template-columns: minmax(0, 1fr);`，并让 `.diff` 设 `min-width: 0;`、`.diff-line` 设 `white-space: pre-wrap; overflow-wrap: anywhere;`（与成员页 `.log` 一致自动折行，避免在默认隐藏滚动条的抽屉里找不到横向滚动）。

## S11 临时成员干完就离开，看板上留着已不在群里的名字
结论: 以后
理由: 仅 1/10（t05，轻微）命中。临时助手合并交接后离开（`quattro dismiss`）是保持群成员精简的刻意设计（`lead.md` 规则），且对话流已有加入/离开的系统记录。数据库中被移出成员其实做了软删除保留（`members.removed = 1`），后续可在返回卡片详情或群详情时附带历史成员的角色/引擎信息并标“已离开”，但当前不影响主流程，留待后续打磨即可。

## S12 消息下方的小图标没有文字
结论: 不做
理由: 1/10（t06，轻微）命中，第 1 轮 R15 已以 3:1 决定不做。`MessageRow.tsx` 的三个快捷按钮均有清晰的 `title` 悬停提示（“回复这条”“复制”“转成任务卡”），测试者仅因命令行自动化未触发悬停才没看到；常驻文字会破坏对话区的安静感。

---

## 代码核查中发现但用户未报的重要问题

1. **Antigravity（`agy`）引擎的实时进度与运行日志解析完全失效**（`crates/quattro/src/engine.rs:80`、`apps/gui/src/lib/format.ts:72`、`apps/gui/src/lib/runlog.ts:42`）：本轮测试机未装 `agy` 所以未被测出，但一旦使用 Antigravity 成员会出现三连问题：（a）`engine.rs::describe_tool` 只查找小写字段 `file_path`/`command`/`pattern`，而 `agy` 工具调用参数为首字母大写的 `Path`/`CommandLine`/`Query`/`Pattern`，导致永远拿不到参数、只返回裸工具名（无冒号）；（b）`format.ts::activityLabel` 因无冒号把所有 `agy` 动作一律显示为“在整理思路”，且未识别 `read_file`/`edit_file`/`write_file`/`run_command` 等工具名；（c）`runlog.ts::readableRun` 只解析了 `o.type`（Claude/Codex），完全未处理 `agy` 的 `o.event === "step_update" | "result"`，导致 `agy` 成员页点开运行记录全部退回不可读的原始 JSON。
2. **命令面板跳转“群设置”或删群时未关闭“改动”面板**（`apps/gui/src/lib/store.ts:212,266`）：`actions.openSettings()` 重置了 `openCard: null` 却漏了 `openChanges: false`——若用户正开着“改动”抽屉，按 `⌘/Ctrl+K` 选“群设置”时，抽屉仍盖在右侧栏上方把刚滚出来的群设置完全挡住；同理 `group_removed` 删除当前群时也漏了重置 `openChanges: false`。
3. **未安装的引擎在启动预取模型时固定产生 HTTP 400 控制台报错，且建群/招人时仍允许点选未安装引擎**（`crates/quattro/src/api.rs:271`、`apps/gui/src/features/members/models.ts:60`）：绝大多数用户电脑不会同时装齐 Claude Code、Codex、Antigravity 三个 CLI，但前端启动时 `prefetchModels` 无条件请求全部三个 `/api/engines/{engine}/models`，未安装的引擎直接返回 `400 Bad Request`，导致浏览器每次启动都刷出红字网络报错（t01/t02/t04/t07 均看到 `Console: 2 errors`），且用户在新建群时若误点未安装的引擎，要等首轮运行才报错。建议接口以 `200` 返回 `{ available: false, models: [], error }`（或在缓存已知不可用时在引擎选择器上温和提示未安装/不可用）。
