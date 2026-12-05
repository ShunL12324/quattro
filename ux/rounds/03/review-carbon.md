# 第 3 轮体验报告评审（Carbon）

## S1 改动面板里的文件行不像能点，多数人没看到 diff
结论: 做
理由: 5/10 用户命中（t01 t03 t04 t06 t10），包含本轮 3 个“严重”问题中的 2 个（t03、t04），是阻碍达成收敛条件的首要瓶颈。第 2 轮解决了“改动”面板的入口发现率（9/10 打开了面板），但面板内的 `.changes-file`（`ChangesSheet.tsx:147,200`、`changes.css:62`）在静止态下 `background: none; border: 0`，右侧也没有任何箭头或操作提示，看起来就像“修改 + 文件名”两列纯文本（而同应用的 `.panel-fold` 和 `.run-row` 右侧都有 `chevron-right` 指示可展开/进入）。此外，10 位用户里有 5 位本轮只改了 1 个文件，点消息下方的“改动 · 1 个文件”后还要面对只有一行的列表再点一次，既多一步，又导致部分测试者误点到左侧聊天里的同名文件名。改动局限在 `ChangesSheet` 组件与样式，成本极低、收益直接。
改法:
1. `apps/gui/src/features/changes/ChangesSheet.tsx` + `changes.css`：给所有 `.changes-file` 行补上明确的静止态可点击特征——使用柔和底色条（或浅内描边列表项）并在行尾固定放一个浅灰 `<Icon name="chevron-right" size={14} />`（复用现有的悬停右移微动效，文件行可配浅色 `差异` 小字提示），让用户不用悬停也能一眼看出整行可点开查看。
2. `apps/gui/src/features/changes/ChangesSheet.tsx`：当从具体消息下的“改动 · 1 个文件”标签进入（`focusRun !== null`）且该轮恰好只有 1 个可看 diff 的文件（`t.files.length === 1 && t.files[0].diffable`）时，直接打开该文件的 diff 视图；左上角原有的返回按钮可随时退回完整改动概览。

## S2 改动面板和 lead 的汇报里的 git 用词看不懂
结论: 做
理由: 4/10 用户命中（t01 t02 t06 t10）。两处文案让非开发用户甚至工程师对“文件到底写进我目录没有”产生怀疑：（1）`ChangesSheet.tsx:113` 副标题写“只读：团队在这个群的目录里改了什么”，t06 误以为目录本身只读；`ChangesSheet.tsx:187` 在合入提交后显示“所有仓库都没有未提交的改动”，t01 看到“没有…改动”反而怀疑文件没写进自己的文件夹；“还没提交的”“最近提交”对不懂 git 的人像“还没保存进文件夹”；（2）`playbook.md:22` 写着 `where (branch/worktree/path)`，诱导 `lead` 向老板汇报“已合并到主分支”而不是直说“已写进项目目录”。纯文案与提示词微调，零架构成本。
改法:
1. `apps/gui/src/features/changes/ChangesSheet.tsx`：副标题去掉易误解的“只读：”，改为 `团队在项目目录里改了什么`（桌面版 `inTauri` 在列表态顶栏也常驻一个安静的“打开目录”按钮，方便产品经理直接打开 `about.html` 等产物）；将 `所有仓库都没有未提交的改动` 在 `turns.length > 0` 时改为 `改动都已在目录中，并已记入版本历史`（无记录时为 `目前没有未记入版本历史的改动`）；将 `还没提交的` 改为 `还没记入版本历史的（文件已在目录里）`，`最近提交` 改为 `最近版本记录（git 提交）`。
2. `crates/quattro/prompts/playbook.md`（`SPEAK` 第 22、28 行）：收紧对 `@boss` 的汇报措辞——向老板交代位置时直接说项目目录里的文件路径（如“已写入 `about.html`”），除非老板主动问起或改动尚未合入主目录，否则不说“主分支 / 合入 main / commit”等 git 术语。

## S3 "Codex 不可用 · Antigravity 未安装"没说原因和下一步
结论: 做
理由: 3/10 用户命中（t02 t06 t07）。真实用户的电脑通常只装了 1 个 CLI 引擎，在新建群弹窗看到 `Codex 不可用 · Antigravity 未安装` 却没有任何定心说明时，新手不知道“是不是环境坏了、要不要先去装”（t02、t06），而运维向用户想知道“为什么不可用”（t07）。后端 `/api/engines`（`models.rs:53`）其实已经返回了 `error` 原因字符串，只是前端 `setup.tsx:24` 把它丢掉了。几行前端文案即可同时安抚新手并给排查者留出原因。
改法: `apps/gui/src/features/members/setup.tsx`（`EnginePicker`）：当当前选中的引擎本身可用时，将底部提示改为 `{off.join(" · ")} · 有一个可用即可开始`，并把各不可用引擎的 `s.error` 挂在 `title` 上供悬停查看具体原因；若用户主动点选了不可用的引擎，则在下方直接显示该引擎的具体原因与下一步（未安装提示“这台电脑未安装该命令行工具，请换用已安装的引擎”，不可用显示具体报错摘要）。

## S4 填了目录后，看不到群会叫什么
结论: 做
理由: 3/10 用户命中（t01 t02 t04）。桌面版点“选择”文件夹时 `NewGroup.tsx:26` 会自动填入目录名，但手输或粘贴路径时（`NewGroup.tsx:78`）群名框占位符始终固定为 `默认取目录名`，用户要建完群才知道叫 `project`。动态更新占位符只需 2 行代码，既不抢改用户的输入值，又能让用户在建群前一眼看到默认群名（觉得 `project` 太笼统时也会顺手改名）。至于 t04 顺带提到的长路径截断，失焦时将输入框滚回开头配合现有 `title` 即可；原生 `<dialog>` 关闭过渡动画（1/10）不值得引入异步卸载状态以免干扰建群后的焦点交接。
改法: `apps/gui/src/app/NewGroup.tsx`：从 `cwd` 派生默认目录名 `const fallback = cwd.trim().replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? "";`（排除裸 `~`），将群名 `<input>` 的 `placeholder` 改为 `fallback ? \`默认：\${fallback}\` : "默认取目录名"`；给工作目录 `<input>` 加 `onBlur={(e) => { e.currentTarget.scrollLeft = 0; }}`。

## S5 工作中的状态行被截断，看不出在做什么
结论: 做
理由: 2/10 命中进度信息过少（含 t07 唯一标为“严重”的项，及 t03），另 1/10（t08）命中回复出现后状态仍停留“在发消息”。核查代码定位到三处具体缺陷：（1）`format.ts:96-99` 只匹配了裸 `quattro (say|card|board|read|ask)`，漏掉了 `quattro guide`、`team`、`recruit`、`dismiss` 及带路径的 `{{bin}}` 调用，导致内部命令直接掉进兜底显示成用户看不懂的 `运行 quattro…`（t07）；（2）`format.ts:102` 把所有外部命令砍到只剩程序名还硬拼了一个省略号 `运行 ${base(prog)}…`，既把 `npm test` / `node --check app.js` 的关键动作吃掉了，又让 t03、t07 误以为界面发生了文字截断；（3）`app.rs::post` 在成员执行 `quattro say` 的瞬间就把消息推到了聊天区，但引擎子进程还要几秒才收尾退出，这期间 `member.activity` 一直停在 `Bash: quattro say …`，造成回复已经在上面了、底下还挂着 `lead 在发消息 6 秒`（t08）。修法集中且成本低。
改法:
1. `apps/gui/src/lib/format.ts`（`activityLabel`）：匹配所有 `quattro` 子命令（含完整二进制路径）并译为人话（`guide` → `在准备方案`，`recruit|dismiss|team|models` → `在调配成员`，绝不再出现 `运行 quattro…`）；对普通命令去掉伪造的末尾 `…`，截取首个简单命令（`|`、`&&`、`;` 之前），保留 `git`/`npm`/`pnpm`/`cargo`/`go`/`pytest` 的子命令（如 `运行 npm test`、`运行 git commit`）以及 `node`/`python` 的脚本文件名或 `-m` 模块名（如 `运行 node app.js`、`运行 unittest`），完整命令仍放 `title`；新增 `"finishing"` → `在收尾`。
2. `crates/quattro/src/app.rs`（`post`）+ `apps/gui/src/features/chat/Typing.tsx`：当 `status == "working"` 的成员发出消息且当前 `activity` 是 `quattro say/ask` 时，`post` 立即将其 `activity` 更新为 `"finishing"` 并推送 `Event::Member`，避免消息发出后仍显示“在发消息”；`Typing.tsx` 的耗时前加间隔点 `· 6 秒`，避免被连读成“发消息用了 6 秒”。

## S6 决定在对话和侧栏各显示一整遍；选项不能点
结论: 做
理由: 4/10 用户命中（t02 t09 t10 反馈重复与嵌套滚动；t03 t09 提到选项点选与识别说明）。分两部分判断：（1）**侧栏重复与双层滚动应当改**：右侧栏“待你决定”的定位是防漏看的待办索引与跳转入口（点卡片调 `jumpTo(m.id)` 跳回对话上下文），而不是在 272px–300px 窄栏里把 20 多行方案原文按 14px 字号再完整排版一遍；尤其 `shell.css:499` 给 `.panel-body` 设了 `max-height: 340px; overflow-y: auto`，嵌在 `.panel-scroll` 里形成了局促的滚动条套滚动条。（2）**把 A/B/C 选项做成点击即发送的按钮不应做**：老板已定核心形态是群聊，且本轮 5 位回答选项的用户里有 4 位都在回复里附带了补充条件（如 t03“选 B，直接修，不用补测试了”、t09“B，用中文写”），纯文本回复反而更自然；用正则去解析自由 Markdown 里的选项还会与编号清单冲突。针对 t03“没看懂系统怎么认出我在回答”的疑惑，在有待决定项时动态提示输入框占位符即可零干扰讲明白。
改法:
1. `apps/gui/src/features/panel/Panel.tsx` + `panel.css` + `app/shell.css`：去掉 `shell.css:498` 中 `.panel-body` 的 `max-height: 340px; overflow-y: auto` 消除嵌套滚动；将侧栏 `.needs-text` 字号收紧为 `var(--text-sm)` 并限制摘要高度（如最多展示约 5 行，超出部分渐隐并在操作行旁提供安静的“看全文”定位到对话 `#m${m.id}`，仅当该消息未加载在当前对话流中时支持就地展开）。不做可点击选项按钮。
2. `apps/gui/src/features/chat/Composer.tsx`：当当前群存在未答复的 `asks` 且未点特定引用（`replyId === null`）时，将输入框 `placeholder` 动态改为 `直接输入即可回答 lead 的问题（不 @ 别人默认发给 lead）`。

## S7 lead 的消息排版仍有挤在一起的地方
结论: 做
理由: 2/10 直接命中（t02 t09；t04 相关），影响方案与汇报的可读性。核查代码定位到两处确定性排版缺陷：（1）`chat.css:413` 写了 `:is(p + p, ul, ol, pre, blockquote, .md-table) { margin: 6px 0 0; }` 而 `p { margin: 0 }`——这意味着列表、代码块或引用块后面的段落（如 `ul + p`、`ol + p`）哪怕 Markdown 里写了空行，`margin-top` 也是 `0px`，紧贴在最后一项下面；同时 `li + li` 也是 `0` 间距；（2）`Markdown.tsx` 仅加了 `remarkBreaks`，在 CommonMark 规则下若 LLM 在列表最后一项后未空行直接写总结句（如 `2. …\n只改 README`），该句会被当作最后一个 `<li>` 的惰性续行缩进吞入列表内。几行 CSS 与预处理即可彻底修好。
改法:
1. `apps/gui/src/features/chat/chat.css`：将第 413 行块间距选择器改为相邻块级通用规则 `:is(.msg-body, .bubble, .md) > :is(p, ul, ol, pre, blockquote, .md-table) + :is(p, ul, ol, pre, blockquote, .md-table) { margin-top: 6px; }`，并补上 `:is(.msg-body, .bubble, .md) li + li { margin-top: 3px; }`。
2. `apps/gui/src/features/chat/Markdown.tsx`（`tokenize`）：在代码块以外，当列表项行（`^\s*(?:[-*+]|\d+\.)\s+`）紧跟一行非缩进、非列表项的普通文本时，自动补一个空行结束列表，避免后续说明被并进最后一个列表项。

## S8 改动面板盖住对话和输入框
结论: 做
理由: 3/10 用户命中（t04 t07 t09）。当前 `.sheet`（`board.css:143`）以 `position: absolute; right: 0; width: min(560px, 100%)` 浮在 `.shell` 上：在 1280 宽下除了盖住右侧栏，还会遮掉对话区右侧约 250px 和发送按钮（t04）；在 1024 宽下盖住大半个聊天区（t09）；在看板页盖住半张看板并把居中的空状态卡片拦腰截断（t07）。用户打开“改动”最核心的动作就是对照 `lead` 的聊天汇报核验 diff（如 t02、t10），遮住聊天正文和输入框直接破坏了左右对照体验。改为并排网格列只需十几行布局样式。
改法: `apps/gui/src/app/App.tsx` + `shell.css` + `features/board/board.css`：当 `openChanges || openCard !== null` 时，给 `.shell` 加 `.shell--sheet`（`grid-template-columns: var(--rail-w) minmax(0, 1fr) clamp(320px, 35vw, 460px)`），让 `.sheet` 作为第 3 列并排渲染（`grid-row: 2; grid-column: 3; position: relative; width: auto`，对话页临时接替 `.panel-col` 的列位，看板页在右侧分出独立列），使左侧对话、输入框发送按钮及看板三列自动收窄重排、全程零遮挡。

## S9 多人并行时看不清谁在做什么、哪个文件是谁改的
结论: 以后
理由: 仅 1/10（t05，轻微）命中，且测试者自述是等了约 1 分钟才截图，错过了进行中的成员格呼吸灯与底部多人工作提示。至于“改动”面板把文件都记在 `lead` 名下、且分成“2 个文件 + 1 个文件”两组，根因是架构层面的：并行成员在各自独立的 git worktree 中改代码，而 `snapshots.rs` 对比的是主工作目录 `cwd` 在每轮前后的变化，所以只有 `lead` 执行合并的轮次才会触发主目录快照（`c` 先合入一轮、`a/b` 后合入一轮，因此拆成了两条 `lead` 记录）。要把合入后的文件溯源到原 worktree 成员、以及折叠连续的加入/离开系统通知，属于完整的多人并行可观测性增强，涉及快照与 git 历史关联设计，放到后续专门做更稳妥。

## S10 键盘：首页"新建群"按钮按 Tab 看不到焦点；没处写快捷键
结论: 做
理由: 1/10（t08，轻微）命中，对纯键盘用户是确定性体验问题。主按钮和幽灵按钮丢失焦点环的缺陷已在 `5427e0a` 中修复，但顺带核查 `focus.css` 发现第 2 轮新增的两个 `<button>`（消息下方的 `.turn-chip` 和侧栏折叠标题 `.panel-fold`）仍漏在 `:focus-visible` 列表之外；同时键盘党第一眼就会按左栏标出的 `⌘K` 打开命令面板（`Palette.tsx`），但面板里既没有像 `@` 菜单（`Composer.tsx:510`）那样写明 `↑↓ / ↵ / Esc`，也没有在“新建群”等命令旁标出快捷键。保持首页空状态安静不堆键帽，把快捷键提示补在 `⌘K` 命令面板内最克制、成本极低。
改法:
1. `apps/gui/src/styles/focus.css`：将 `.turn-chip` 与 `.panel-fold` 加入统一的 `:focus-visible` 焦点环选择器。
2. `apps/gui/src/app/Palette.tsx` + `styles/overlays.css`：复用 `<Key>` 组件在命令面板底部加一行与 `Composer` 菜单一致的按键提示栏（`↑↓ 选择 · ↵ 打开 · Esc 关闭`），并在面板内的“新建群”项右侧显示 `⌘N` / `Ctrl+N`（以及补一项“收起 / 展开侧栏”标 `⌘\` / `Ctrl+\`）。

## S11 看板：右上角侧栏开关在看板上变灰；空列没有提示；"多大算大"
结论: 不做
理由: 2/10（t05 t07，均为轻微）提及的三处细碎感受，均不构成操作阻碍：（1）切到看板时保留变灰的侧栏按钮占位，是为了让紧挨着的“对话 / 看板”分段控件和“改动”按钮保持固定位置、切换时不发生水平跳动；（2）看板有卡片时列头已明确标出 `01 待开始 0` / `02 进行中 0`，再往每个空列塞空状态文字违背“默认安静”原则；（3）“多大算大”本就是由 `lead` 分流判断的弹性职责，空状态卡片已同时说明“你也可以在任何一条消息上选『转成任务卡』”，无需规定死板门槛。

## S12 lead 的判断：明显的 bug 也先停下来问；做英文页面前没问语言
结论: 不做
理由: 2/10（t02 t03，均为轻微），且两人的诉求方向正好相反：t03 说“运行测试会失败”，但项目里其实根本没有测试文件，`lead` 没有盲猜改代码而是先 `quattro ask` 确认——这正是 t01、t02、t09、t10 反复夸“让人放心、守约”的分寸感；t02 的原网站本身是英文界面，`lead` 先保持页面语言一致并在汇报中主动说明可一键改中文，判断同样合理。当前 `playbook.md` 的升级拍板边界处于健康平衡点，向任一侧调偏都会伤及另一类用户。

## S13 其他零散
结论: 不做
理由: 两项均仅 1/10（t04，轻微）：消息下方操作图标不加常驻文字已在第 1 轮（R15）和第 2 轮（S12）明确决定不做（已有 `title` 悬停提示，常驻文字破坏对话安静感）；单次回复里一处句号缺失属于模型偶发断句，非产品缺陷。

---

## 代码核查中发现但用户未报的重要问题

1. **新建群与添加成员把默认引擎写死为 `claude`，且允许选用“未安装 / 不可用”的引擎提交，只装了 Codex 或 Antigravity 的用户按默认建群后首轮必败**（`apps/gui/src/app/NewGroup.tsx:16`、`apps/gui/src/features/members/Recruit.tsx:13`、`apps/gui/src/features/members/setup.tsx:27`、`crates/quattro/src/app.rs:101`）：测试环境恰好装了 Claude 所以未被撞上，但真实用户电脑若只装了 Codex 或 Antigravity，按弹窗提示“保持默认即可开始”直接建群仍会绑定未安装的 `claude`，发第一条消息就触发进程启动报错；即便装了 Claude，在 `EnginePicker` 点选半透明的“未安装”引擎也能成功建群并在首轮报错。应当从 `useEngineStatus()` 默认选中第一个 `available` 的引擎，并在前端/后端拦截已知不可用引擎的提交。
2. **`ChangesSheet` 正在看某个文件 diff 时，点对话里的“改动 · N 个文件”毫无反应；且关闭抽屉时无条件把焦点抢回旧按钮**（`apps/gui/src/features/changes/ChangesSheet.tsx:29,34,68-78`、`apps/gui/src/features/board/TaskSheet.tsx:24-33`）：`ChangesSheet` 仅以 `key={active}` 挂载，当 `focusRun`（`changesRun`）更新时不会重置内部的 `open` 状态——一旦用户点进了某个文件的 diff，再点聊天里另一轮的“改动 · N 个文件”标签完全不会切过去（S8 改为并排布局后更常发生）；同时 `ChangesSheet` 与 `TaskSheet` 的卸载清理函数无条件执行 `opener?.focus()`，当用户是因为点顶栏“看板”、点左栏换群或按 `⌘K` 进“群设置”而顺带关掉抽屉时，焦点会被强行拽回之前打开抽屉的按钮。应在 `focusRun` 变化时重置/定位 `open`，且仅当焦点仍在抽屉内部（按 `Esc` 或点关闭按钮）时才恢复 `opener` 焦点。
3. **消息与回合改动的关联依赖整秒级时间戳（`SecondsFormat::Secs`），连续回合在 1–2 秒内衔接时会错挂或漏挂“改动 · N 个文件”标签**（`crates/quattro/src/model.rs:151`、`apps/gui/src/features/chat/ChatView.tsx:34-45`）：`now()` 只精确到秒，而 `ChatView` 按 `turns` 倒序用 `[started_at, ended_at + 2000ms]` 反推哪条消息属于哪一轮——当同一成员连续两轮紧密衔接（如并行合并时前一轮合入文件未发言、后一轮合入剩余文件并总结汇报，或同秒结束与再唤醒），就会出现标签挂错消息或前一轮改动在对话中失去标签入口（也是 t05 遇到“说三个文件完成但按钮写 2 个文件”的诱因之一）。将 `now()` 提升为毫秒精度（`SecondsFormat::Millis`，与现有的 `new Date()` 和 `slice(11, 16)` 完全兼容），或在成员发言入库时直接关联其当前运行中的 `run_id`，即可精确归属。
