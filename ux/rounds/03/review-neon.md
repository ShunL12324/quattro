# 第 3 轮 UX 评审（neon）

## S1 改动面板里的文件行不像能点，多数人没看到 diff
结论: 做
理由: 本轮头号严重问题（5/10 踩中，t03、t04 标为严重），卡住了“看到具体改了哪几行才敢信任团队”的最后一步。核查 `ChangesSheet.tsx`（146–164、199–217、239–254）和 `changes.css`（62–85）：`.changes-file` 只是无底色行 + 两字状态 + 文件名，既没有右侧箭头，也没有“点一项看差异”的提示，不悬停时看起来像静态清单；此外，当一轮只改了 1 个文件时，老板从消息下的“改动 · 1 个文件”点进来还要再点一次才能进 diff。改动很小、零风险，直接打通信任闭环。
改法:
- `apps/gui/src/features/changes/ChangesSheet.tsx` 与 `changes.css`：
  1. 给所有可点击的 `.changes-file` 行右侧补上 `<Icon name="chevron-right" size={14} />`（默认 `--text-4`，悬停时变亮；按钮内的图标会自动触发 `icon-motion.js` 动效），并把列表态顶栏副标题（第 113 行）改为 `"只读查看 · 点任一项看具体改动"`。
  2. 当从消息下的“改动 · N 个文件”带 `focusRun` 打开面板、且该轮恰好只有 1 个可 diff 文件（`files.length === 1 && files[0].diffable`）时，加载完成后自动打开该文件的 diff（保留左上角返回按钮以便退回列表）。
  3. 同步修正 `Escape` 行为（第 70–73 行）：正在看单文件 diff（`open !== null`）时按 `Esc` 先返回列表，在列表态按 `Esc` 才关闭抽屉。

## S2 改动面板和 lead 的汇报里的 git 用词看不懂
结论: 做
理由: 4/10 用户踩中（t01、t02、t06、t10），涵盖后端、产品经理、学生和谨慎用户。t01 的困惑特别典型：lead 说“已合并到主分支”，面板同时写着“所有仓库都没有未提交的改动”，反而让用户怀疑文件到底落没落进自己的目录。不需要藏掉 git 事实（开发者和运维 t07 明确认可区分“未提交”和分支），只需把面板文案说透、并在提示词里约束 lead 对老板优先用白话说明“已写入项目目录”，成本极低。
改法:
- `apps/gui/src/features/changes/ChangesSheet.tsx`：
  1. 仓库干净时的提示（第 187 行）：有本轮记录（`turns.length > 0`）时改为 `"没有未提交的修改（改动已写入目录并保存进版本记录）"`，否则改为 `"没有未提交的修改"`，消除“什么都没改”的错觉。
  2. 列表分区与标签：`"还没提交的"`（第 198 行）改为 `"还没提交（已写入目录）"`；`"最近提交"`（第 237 行）改为 `"最近提交记录"`；`KIND.worktree` `"成员分支"`、`KIND.repo` `"仓库"` 保留简短。
- `crates/quattro/prompts/playbook.md`（第 28 行）：在 `to the boss: plain words` 补充一句——向老板汇报完成时，优先说清“已写入项目目录”和改了哪些文件；涉及 git 状态用白话说明（如“已写入目录，还没提交 git”或“已写入目录并提交”），除非老板主动聊分支，避免只抛“已合并到主分支”这类术语。

## S3 "Codex 不可用 · Antigravity 未安装"没说原因和下一步
结论: 做
理由: 3/10 用户在打开产品的第一个弹窗就被这行字绊住（t02 产品经理最直接：“不知道和我有没有关系，要不要先处理”）。核查 `apps/gui/src/features/members/setup.tsx:17-44` 与 `crates/quattro/src/models.rs:62-74`：后端 `EngineStatus` 已经返回了具体失败原因 `error` 和是否未安装 `missing`，但 `EnginePicker` 把原因丢掉了，只拼了一串冷冰冰的 `Codex 不可用 · Antigravity 未安装`，既没说为什么，也没告诉用户“不用管它，直接用当前可用的就行”。几行前端改动就能把首次建群的焦虑消掉。
改法:
- `apps/gui/src/features/members/setup.tsx`（`EnginePicker`，第 17–44 行）：
  1. 为每个不可用引擎的提示片段加上 `title={s.error}`（悬停可看真实报错，如配置不兼容或未在 PATH 中找到）；当至少有一个可用引擎时，在 `.engine-note` 后补半句 `" · 保持当前可用引擎即可开始"`，明确告知无需现在处理。
  2. 若用户手动点击切换到不可用引擎，在选择器下方直接把该引擎的一行简短 `s.error` 原因展示出来，不再藏进模型下拉菜单底部。

## S4 填了目录后，看不到群会叫什么
结论: 做
理由: 3/10 用户踩中（t01、t02、t04）。核查 `apps/gui/src/app/NewGroup.tsx:26, 33, 101`：桌面端用 `pick()` 选文件夹时会顺手把目录名填进 `name`，而粘贴/手输路径时群名框的 `placeholder` 一直写死 `"默认取目录名"`，直到建完群才知道叫 `"project"`，两端行为也不一致。2 行前端代码即可实时预览默认群名。至于 t04 顺带提的“长路径截断、弹窗关闭无过渡”：第 2 轮已加了 `title={cwd}` 悬停看全，把弹窗略放宽到 520px 即可；给 native `<dialog>` 做延迟卸载退场动画容易引入焦点竞态，暂不做。
改法:
- `apps/gui/src/app/NewGroup.tsx`：
  1. 从 `cwd` 实时派生 `const dirName = cwd.trim().split(/[\\/]/).filter(Boolean).pop() ?? "";`，把群名输入框的 `placeholder`（第 101 行）改为 `dirName ? \`默认：${dirName}\` : "默认取目录名"`。
  2. `<Dialog width={520}>`（第 58 行），让长路径框多露出一段。

## S5 工作中的状态行被截断，看不出在做什么
结论: 做
理由: 2/10 踩中，其中运维 t07 标为严重（看到 `"运行 quattro… 3 秒"`），t03 看到 `"运行 node… 11 秒"` 同样以为界面把文字截断了；另 t08 遇到回复已发出、底部还留着 `"lead 在发消息 6 秒"`。核查 `apps/gui/src/lib/format.ts:94-103` 根因很明确：第 2 轮为了不吐整串 shell 管道，把所有未匹配命令砍成只剩首个程序名并硬拼 `…`，导致两个问题——① `quattro recruit/dismiss/guide/team` 等子命令漏配，直接把内部命令名 `"运行 quattro…"` 露给用户；② 像 `node --check app.js`、`npm test`、`python3 -m unittest` 这种很短的命令也被硬砍成 `"运行 node…"`，反而让用户误以为被截断。同时成员调完 `quattro say` 后进程还要几秒收尾，活动状态还停在 `"在发消息"`。改约 25 行就能在保持单行安静的前提下说清团队正在干什么。
改法:
- `apps/gui/src/lib/format.ts`（`activityLabel`，第 94–103 行）：
  1. 补全 `quattro` 子命令映射：`quattro recruit` → `"在招募成员"`、`quattro dismiss` → `"在移出成员"`、`quattro guide` → `"在查团队约定"`、`quattro team` → `"在看成员列表"`、其余 `quattro` 子命令 → `"在协调团队"`，绝不显示 `"运行 quattro…"`。
  2. 为高频开发命令加人话映射：测试（`pytest`/`unittest`/`npm test`/`pnpm test`/`cargo test`/`vitest`/`jest`）→ `"在跑测试"`；查看文件（`git status/diff/log/ls-files`、`ls`/`find`）→ `"在查看文件"`；搜代码（`rg`/`grep`）→ `"在搜索代码"`；整理代码（`git commit/merge/worktree`）→ `"在整理代码"`；检查构建（`node --check`/`tsc`/`cargo check`/`cargo build`）→ `"在检查代码"`。
  3. 兜底分支不再只留程序名硬加 `…`：按 `&&` / `||` / `|` / `;` 取首段简单命令，保留程序名与关键参数并用 `clip(..., 28)` 自然裁剪（短命令完整显示，无多余省略号）；继续保留 `Typing.tsx:34` 的 `title={one.activity}` 悬停看完整命令。
- `crates/quattro/src/app.rs`（`post`，第 177–198 行）：当成员（非 `boss`/非 `system`）调用 `quattro say` 或 `quattro ask` 发完消息且当前状态为 `working` 时，顺手将其 `activity` 置为 `"finishing"`（前端 `format.ts` 映射为 `"收尾中"`），避免消息已出现在对话里、底部还停着 `"在发消息 6 秒"`。

## S6 决定在对话和侧栏各显示一整遍；选项不能点
结论: 做
理由: 4/10 用户反馈同一段长方案在对话和右栏各贴一整遍，右栏窄还要再滚一次（t02、t09、t10，在 1024 宽窗口更明显）；另 t03、t09 希望选项能点选、t03 没看懂直接打字怎么自动变成“已决定”。这里分两层处理：
- **右栏卡片收成摘要（本轮做）**：右栏“待你决定”的职责是在长对话中提醒与快速定位，第 2 轮把整篇 `<MarkdownBody>` 搬进窄侧栏反而制造了大片重复、还把下面的“群设置”挤出视口。收成前几行摘要 + 点击定位全文 + 回复按钮，既符合“默认安静”，也保住提醒价值，改动极小。
- **结构化可点选项（以后）**：Quattro 的 `quattro ask` 面向开放决策（版本号、方案微调、“选 B 但用中文”等），强行做按钮选项需要改 CLI 协议、提示词和前端交互，且容易误把非单选问题做成死选项，放到以后统筹评估。对 t03 的疑问，在卡片按钮旁补极轻的提示即可消解。
改法:
- `apps/gui/src/features/panel/Panel.tsx` 与 `panel.css`：
  1. `.needs-text` 去掉消息开头的 `@boss` 前缀，并用 `max-height: 5.2em; overflow: hidden`（或 3–4 行截断 + 底部柔和遮罩）只展示摘要，不再在窄侧栏里重复滚动整篇长方案；卡片保持点击 `jumpTo(m.id)` 跳到对话看全文，并把第 77 行的点击排除从 `.closest("button")` 补全为 `.closest("button, a")`。
  2. 在 `.needs-actions` 的 `"回复 lead"` 按钮右侧加一句低对比短提示 `"或直接发消息回答"`（`--text-4`、`--text-2xs`），解释直接输入即可自动结算为“已决定”。

## S7 lead 的消息排版仍有挤在一起的地方
结论: 做
理由: 2/10 用户（t02、t09）明确遇到方案和汇报排版粘连。核查 `apps/gui/src/features/chat/Markdown.tsx:33` 与 `chat.css:409-419`：虽然第 2 轮加了 `remark-breaks`，但 CommonMark 规范里列表项后若没有空行而紧跟下一行文字，会被解析成最后一项的续行（`<li>` 内部 `<br>`），导致“只改 README，不动代码”“改动已经提交到主分支”被吞进最后一条列表项里；同时 `chat.css` 里 `li` 之间零间距、`ul/ol` 下方也无外边距，A/B/C 选项和段落紧挨着。光靠提示词约束模型容易漏，前端做轻量规范化 + 补几行间距最稳。
改法:
- `apps/gui/src/features/chat/Markdown.tsx`（`tokenize`，仅在代码块之外）：当列表项行（`^\s*(?:[-*+]|\d+[.)])\s+`）后面紧跟一个非空、非缩进、非列表项、非引用的普通段落行（如 `说明：`、`选项：`、`只改…`）时，自动在两行之间插入一个空行，让列表正确闭合。
- `apps/gui/src/features/chat/chat.css`（第 413–419 行）：给 `:is(.msg-body, .bubble, .md) li + li` 增加 `margin-top: 3px;`，给 `:is(.msg-body, .bubble, .md) :is(ul, ol)` 补上下外边距（`margin: 6px 0;`），避免列表紧贴后续段落。
- `crates/quattro/prompts/playbook.md`（第 41 行）：在 `layout:` 补一句 `blank line after a list before the next paragraph`。

## S8 改动面板盖住对话和输入框
结论: 以后
理由: 3/10 用户提到（t04、t07、t09）。改动面板 `.sheet` 与任务详情页共用右侧只读浮层定位（`board.css:143-156`，宽 `min(560px, 100%)`），560px 是正常阅读红绿 diff 所需的最小宽度；若强行改成推挤式分栏，在 1024–1280px 窗口下对话区会被压成极窄一列、两边都难读，而且开关抽屉还会引发聊天滚动位置抖动。1024px 窄屏下的抽屉宽度与自动收起右栏属于整体响应式布局问题，与第 1 轮 R16 保持一致，留待专门的窄屏布局轮次一起处理。

## S9 多人并行时看不清谁在做什么、哪个文件是谁改的
结论: 做
理由: 虽仅 1/10（t05）测了多助手并行，但多成员协作是 Quattro 的核心场景，其中三处痛点成本差异很大，适合分层落：
- **看板“已离开”措辞易被读成任务状态（做，1 行）**：`Board.tsx:29` 在单字母负责人名旁写 `a 已离开`，在“已完成”列里容易被误读成任务状态；改成 `a（已离群）` 就能和人名绑死。
- **消息下芯片与多人工作状态行信息不足（做，小改）**：`MessageRow.tsx:183` 写 `"改动 · 2 个文件"`，在 lead 分两轮合并 3 个助手成果时容易被理解成“总共只改了 2 个文件”；改成 `"本轮改动 · N 个文件"` 更准确。同时 `Typing.tsx:41-51` 在多人并行时只写 `"a、b、c 在工作"`，把每个人的当前动作全藏起来了，补上悬停明细与 2–3 人简短动作即可在不加新面板的前提下看清并行进度。
- **按原助手归属合并后的文件、聚合跨轮合并计数、折叠连续离群系统消息（以后）**：核查 `scheduler.rs:168-201`，快照是按单次运行前后对比群主目录生成的，成员在各自 worktree 改动、lead 分批合并进主目录时天然记在 lead 各自运行名下；要把合并后的文件精准反溯到各临时助手并做并行总览，改动较重，放到以后专门设计。
改法:
- `apps/gui/src/features/board/Board.tsx`（第 29 行）与 `TaskSheet.tsx`（第 76 行）：将 `<span className="left-tag">已离开</span>` 改为 `（已离群）`，并加 `title="${c.assignee} 已离开群"`。
- `apps/gui/src/features/chat/MessageRow.tsx`（第 183 行）：芯片文案从 `改动 · {turn.files.length} 个文件` 改为 `本轮改动 · {turn.files.length} 个文件`。
- `apps/gui/src/features/chat/Typing.tsx`（第 41–51 行）：多人同时工作时，为 `.typing-txt` 添加 `title={members.map((m) => \`${m.name}：${activityLabel(m.activity)}\`).join(" · ")}`；当并行人数为 2–3 人时，单行内简短拼接各自状态（如 `a 改 a.txt · b 改 b.txt`，超长自动省略），保留原单行安静形态。

## S10 键盘：首页"新建群"按钮按 Tab 看不到焦点；没处写快捷键
结论: 做
理由: 仅 1/10（键盘用户 t08）测到，但核查代码发现两件很值当的小修：① 主按钮/ghost 按钮的焦点环虽已在 `5427e0a` 修复，但 `controls.css:545` 仍有一条权重高达 `(0, 5, 0)` 的规则盖掉了弹窗/抽屉/成员页内次要按钮的焦点环（如“选择”文件夹、“标记待评审”、“停止/重试/新会话”），且 `.turn-chip`、`.panel-fold` 等控件漏在 `focus.css` 外面；② `Composer.tsx:510-523` 的 `@/#` 菜单底部已经有现成的 `.menu-foot` 键位说明，搬到 `Palette.tsx` 底部并给“新建群”补上快捷键提示只需 10 来行，既不污染首页视觉，又让键盘用户一开 `⌘K` 就全明白。
改法:
- `apps/gui/src/styles/controls.css`（第 545 行）与 `apps/gui/src/styles/focus.css`：用 `:where(.set-group, .sheet, .dialog, .needs) :where(.btn:not(.btn--primary):not(.btn--ghost):not(.btn--danger))` 降低次要按钮底边样式的特异性，不再覆盖 `focus.css`；并在 `focus.css` 补全 `.turn-chip`、`.panel-fold`、`a` 选择器。
- `apps/gui/src/app/Palette.tsx`：① `"新建群"` 项的 `hint` 改为 `isMac ? "⌘ N" : "Ctrl N"`；② 在 `.palette` 底部复用 `.menu-foot` 与 `<Key>` 补上 `↑↓ 选择 · ↵ 确认 · Esc 关闭`。

## S11 看板：右上角侧栏开关在看板上变灰；空列没有提示；"多大算大"
结论: 做
理由: 2/10（t05、t07）提到，三点拆开判断：
- **右上角侧栏开关在看板/成员页变灰（做）**：核查 `App.tsx:121` 与 `GroupHeader.tsx:60-69`，右侧栏只在对话页渲染，切去看板或成员页时侧栏压根不存在，顶栏却留着一个 `disabled` 置灰且 `title` 仍写着“收起 / 展开侧栏”的图标按钮，徒增困惑。非对话页直接隐藏该按钮，1 行条件即解。
- **空列加文字提示（不做）**：全空看板已有居中提示卡；已有任务卡时，列头已经标清 `01 待开始 0`、`02 进行中 0`，再往空列里填占位文字会让看板变杂，违背“默认安静”。
- **写明“多大算大”（不做）**：是否拆任务卡由 lead 根据是否需要分头推进/多步追踪自主裁决，本就没有机械门槛；现有提示（“较大的工作，lead 会拆成任务卡放在这里跟进；小事直接在对话里完成。你也可以在任何一条消息上选「转成任务卡」”）已经清晰且给了老板手动入口。
改法:
- `apps/gui/src/app/GroupHeader.tsx`（第 60–69 行）：将侧栏开关按钮包裹在 `{view === "chat" && (...)}` 中，切到看板或成员页时不再渲染无效的置灰按钮。

## S12 lead 的判断：明显的 bug 也先停下来问；做英文页面前没问语言
结论: 做
理由: 2/10 踩中（t02、t03），只需极轻的提示词微调，不改产品机制。先看 t03：用户说“运行测试会失败，请直接修”，但项目里其实没有测试，lead 靠读代码发现了空输入 bug，这时不擅自猜着改、用 `quattro ask` 确认是负责任的；真正让赶时间的 t03 不爽的是 lead 推荐了选项 A（把排查工作推回给老板），而非推荐更省事的选项 B（直接修它已找到的明显 bug）。再看 t02：老板用中文提需求、原站是英文，界面语言本身就属于 `playbook.md:37` 定义的 `taste/product choices`，补一个具体例子即可大幅减少漏问。
改法:
- `crates/quattro/prompts/playbook.md`（第 37–39 行）：
  1. 在 `taste/product choices` 中补充具体示例（如 `user-facing language when it differs from the boss's`）。
  2. 在 `quattro ask` 规则里补半句：当老板希望尽快处理但需求与现状有出入时，优先推荐最省老板时间、可直接推进的选项，而不是把排查步骤推回给老板。

## S13 其他零散
结论: 不做
理由:
- **消息下操作图标加文字（t04）**：第 1 轮（R15）和第 2 轮（S12）均已明确决定不做。`MessageRow.tsx:48-61` 三个按钮已有 `title` 提示（“回复这条” / “复制” / “转成任务卡”），在每条消息下常驻三段文字会让对话区变得嘈杂，违背安静克制的界面原则。
- **lead 一句话断句不清（t04）**：单次模型生成的偶发措辞瑕疵，无需为此增加规则或改动代码。

---

## 检查代码时发现、用户本轮漏掉的重要问题

1. **次要按钮的键盘焦点环仍被高权重 CSS 覆盖（补充 S10）**
   - `apps/gui/src/styles/controls.css:545` 的 `:is(.set-group, .sheet, .dialog, .needs) .btn:not(.btn--primary):not(.btn--ghost):not(.btn--danger)` 特异性为 `(0, 5, 0)`，强行覆写了 `focus.css`（特异性 `(0, 2, 0)`）的 `box-shadow: var(--focus-ring)`。导致新建群弹窗的“选择”文件夹按钮、任务抽屉的“标记待评审 / 完成 / 重新打开”、成员页的“停止 / 重试 / 新会话”在 Tab 聚焦时仍然完全没有焦点环；另 `.turn-chip` 和 `.panel-fold` 也漏在 `focus.css` 之外。

2. **失败通知里的“看日志 / 重试”对已离群或已恢复的成员存在缺陷，且 `MemberPage` 在渲染期直接改 store**
   - `apps/gui/src/features/members/MemberPage.tsx:67-80`：当 `!m`（临时助手出错后被 lead 移出群）时提前返回，只显示“这个成员已经不在群里了”，把 `useEffect` 已经拉回来的 `runs` 列表全隐藏了，导致老板点失败通知里的“看日志”看不到任何日志。
   - `apps/gui/src/features/chat/MessageRow.tsx:131-147`：历史失败通知上无条件显示“重试”按钮，哪怕成员已离群或已恢复正常（点下去会弹后台报错 toast）；应仅当该成员仍在群内且 `status === "error"` 时显示“重试”。
   - `apps/gui/src/features/members/MemberPage.tsx:27-30`：直接在组件渲染体里调用 `actions.latestRunShown()` 修改外部 store 并通知所有订阅者，违反 React 渲染纯度（应移入 `useEffect`）。

3. **成员页的实时活动显示原始英文工具串，未经过 `activityLabel` 翻译**
   - `apps/gui/src/features/members/MemberPage.tsx:128` 直接输出 `{m.activity || "工作中"}`，点进正在工作的成员页会看到 `"starting"`、`"thinking"` 或整串 `"Bash: git status && ..."`，与对话底部 `Typing.tsx`、右栏 `Panel.tsx` 都走 `activityLabel(m.activity)` 不一致。

4. **改动面板看 diff 时按 `Esc` 直接关掉整个面板，且 `focusRun` 回调 ref 会在每次重渲染时强行滚回**
   - `apps/gui/src/features/changes/ChangesSheet.tsx:70-73`：在单文件 diff 视图按 `Esc` 直接关闭整个改动抽屉，而不是先退回文件列表（看多文件 diff 时很打断节奏）。
   - `apps/gui/src/features/changes/ChangesSheet.tsx:139`：行内回调 `ref={t.run === focusRun ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}` 每次重渲染（如 `runSeq` 刷新）都会重新触发 `scrollIntoView`，用户正在翻其他轮次或仓库提交时会被突然拉回去（应改为只随 `focusRun` 变化执行一次的 `useEffect`）。

5. **未安装 Claude 的电脑建群/添加成员时，仍硬编码默认选中不可用的 Claude**
   - `apps/gui/src/app/NewGroup.tsx:16` 与 `apps/gui/src/features/members/Recruit.tsx:13` 均写死默认 `engine: "claude"`，且 `EnginePicker` 允许直接选中并提交未安装/不可用的引擎。在只装了 Codex 或 Antigravity 的机器上，用户保持默认建群后会立刻遇到首轮失败；应优先默认选中第一个 `available` 的引擎。另 `apps/gui/src/features/members/models.ts:86` 的 `setTimeout(() => void loadStatus(api), 5000)` 未在清理函数里 `clearTimeout`。
