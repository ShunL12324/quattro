# 第 2 轮 UX 评审（neon）

## S1 找不到"改动"入口
结论: 做
理由: 本轮唯一剩余的严重问题，4/10 用户踩中（t02 标严重，t03/t09 压根没看到入口，t10 点开后又被单字标记和重复文件列表困惑）。第 1 轮已经把只读改动后端和抽屉做出来了，但 `GroupHeader.tsx:51-58` 只放了一个无文字的 `branch` 图标（紧挨着带文字的"对话/看板"分段按钮），导致核心信任入口几乎隐身；同时抽屉里把"最近几轮"快照与"仓库未提交"平铺在一起，同一文件出现两次，单字"改/新/删"也不够直观。改动很小、收益极高。
改法:
- `apps/gui/src/app/GroupHeader.tsx` 与 `app/shell.css`：将"改动"入口从纯图标 `.icon-btn` 改为带文字的轻量按钮（`<Icon name="branch" size={14} />改动`，高度与相邻 `<Seg small />` 对齐）；同时在 `apps/gui/src/app/Palette.tsx` 补上"改动"命令项。
- `apps/gui/src/features/changes/ChangesSheet.tsx` 与 `changes.css`：① 将 `STATUS` 单字映射改为清晰两字标签（`修改`、`新增`、`删除`、`重命名`、`冲突`，略加宽 `.chg`）；② 当存在 git 仓库（`roots.length > 0`）时，把仓库的"当前未提交 / 成员分支"排在最前，将"最近几轮改了"收进可折叠的 `<details>`（仅在非 git 目录或仓库干净时默认展开），避免同一个文件在两处重复出现。抽屉保持右侧只读浮层形态（不挤占主列），保持 `Esc` 关闭。

## S2 看板空状态的文字横跨三列，压在列缝上
结论: 做
理由: 4/10 用户一眼发现且观感像"画面出错"。根因明确：`Board.tsx:50-56` 在 `!cards.length` 时仍渲染三列深色空槽，并用 `board.css:302-314` 把 `.board-hint` 设为 `position: absolute; inset: 0` 直接浮在三列和列缝之上，文字被列背景与缝隙生生切断。改动约 10 行，直接修复精致度短板。
改法:
- `apps/gui/src/features/board/Board.tsx` 与 `board.css`：当 `!cards.length` 时，保留三列标题行（让用户看懂 `01 待开始 / 02 进行中 / 03 已完成` 的阶段结构），将空状态说明放入下方跨越三列的单一居中区域（`grid-column: 1 / -1`，统一柔和底色或干净画布、限制文字 `max-width: 420px`），不再把文字悬空压在三列空槽的缝隙上。

## S3 决定和回复的排版：选项挤成一段，换行丢失
结论: 做
理由: 3/10 用户踩中，直接影响 Quattro 核心的 `quattro ask` 决策与阅读体验。核对代码三处根因都很具体：① `Panel.tsx:89` 用 `previewText(m, false)` 渲染右栏待决定正文，而 `lib/format.ts:57` 的 `plain()` 用 `.replace(/\s+/g, " ")` 把所有换行碾成了空格（尽管 `panel.css:194` 写了 `white-space: pre-wrap`）；② `Markdown.tsx:32` 只配了 `remarkGfm`，未把单个 `\n` 转为 `<br>`，导致聊天里常见的单换行选项、代码对照与列表末项后的总结句粘成一整段；③ `chat.css:97-104` 的 `.msg--needs`（`margin: 2px 16px; padding: 10px 12px 30px`）比普通 `.msg`（`padding: 8px 28px 26px`）纵向多出 10px，回答后切回"已决定"时整段内容会明显跳动。注：对话与右栏各出现一次是跨长对话快速定位的必要设计，多位用户认可，应保留。
改法:
- `apps/gui/src/features/chat/Markdown.tsx`（及 `apps/gui/package.json`）：加入 `remark-breaks`（或等价轻量 remark 插件），使单个换行渲染为 `<br>`；同时在 `crates/quattro/prompts/playbook.md` 补一句格式习惯（代码对照用代码块、列表后空一行再写总结）。
- `apps/gui/src/features/panel/Panel.tsx` 与 `lib/format.ts`：右栏 `.needs-text` 改为保留换行的纯文本预览（仅折叠同行空格 `[ \t]+`，保留 `\n`）或直接复用去掉开头 `@boss` 的 `<MarkdownBody>`（同时让 `.needs--jump` 点击排除 `a` 标签）。
- `apps/gui/src/features/chat/chat.css`：将 `.msg--needs` 纵向盒模型与普通 `.msg` 对齐（`margin: 0 16px; padding: 8px 12px 26px`），消除决定完成后整块内容上移的布局跳变。

## S4 等待时的进度文字看不懂、看不出要等多久
结论: 做
理由: 扣除 5 位未在等待中截屏的用户，实际看到等待行的 t09、t10（以及 t06）都撞见了原始 shell 命令管道（如 `运行 git ls-files | head -100 && echo --- &&…`）。AI 轮次无法准确预估剩余时间，**不应**做假的倒计时或进度条；但把 `format.ts` 里常见命令翻译成简短人话成本极低（约 20 行），既维持单行安静，又让非技术用户能看懂团队正在干什么。
改法:
- `apps/gui/src/lib/format.ts`（`activityLabel`，第 67–90 行）：为 `bash/shell/powershell` 补充常见操作映射（`quattro recruit/dismiss/guide`、`git status/log/diff/ls-files`、`ls/find/tree` → "在查看项目文件"；`rg/grep` → "在搜索代码"；`cat/head/tail` → "在读文件"；`pytest/npm test/pnpm test/cargo test/vitest/jest` → "在跑测试"；`cargo build/check/tsc/npm run build` → "在构建检查"；`git commit/merge/worktree` → "在整理分支"）；其余命令按 `&&`/`||`/`|`/`；` 截出首条简单命令再显示，不再吐整段管道；同时收紧第 72 行冒号匹配，避免自然语言里的冒号被误识别为工具名。

## S5 新建群弹窗：路径输入框太窄、对选项没有说明
结论: 做
理由: 6/10 用户在打开产品的第一个弹窗里遇到摩擦（5 人提长路径只见末尾，2 人不确定默认值是否够用、推理强度选什么，1 人担心文件修改权限）。范围要收住：**不做**"改文件前先问我"的权限开关（Quattro 靠自然语言指示 lead 与 `quattro ask` 协作，不引入审批模式），也维持第 1 轮结论**不做**"取消保留草稿"；仅补 3 处极轻的提示与 `title`，低成本消解首次建群顾虑。
改法:
- `apps/gui/src/app/NewGroup.tsx`：① 给工作目录 `<input>` 补上 `title={cwd || undefined}`（`Field.tsx` 第 1 轮已加，此处漏了），并将弹窗宽度微调为 `width={520}`；② 工作目录下加一句 `.help`："成员会读写这个目录的文件；想先看方案再动手，直接告诉 lead 即可"；③ "负责人"分组副说明改为 `"拆任务、找人 · 保持默认即可，建群后随时可改"`。
- `apps/gui/src/features/members/setup.tsx`：在 `SetupFields` 的"推理强度"字段下补上与 `MemberConfig.tsx:62` 一致的一句简短说明（`"越高越仔细，也越慢"`）。

## S6 群设置：说明仍看不懂，占地方
结论: 做
理由: 3/10 用户提到（且 t03 还因右侧常驻展开的"自定义提示"输入框误把任务发进了提示框）。核查代码有两个直接问题：① `GroupSettings.tsx:60` 第 1 轮只改了小字说明，字段名仍叫"成员间接力上限"，"接力"仍是内部黑话；② `Panel.tsx:106-110` 将整个群设置（包括可在成员页修改的负责人引擎/模型/推理强度/自定义提示）常驻展开在侧栏底部，日常无关却占满下半屏，在 1024×700 窗口还被下沿截切。默认折叠"群设置"既符合"默认安静"，也一并解决误输入与底边截断；1024px 窄窗响应式宽度维持第 1 轮 R16 的"以后"。
改法:
- `apps/gui/src/features/panel/Panel.tsx`、`panel.css` 与 `lib/store.ts`：把侧栏底部的"群设置"改为默认折叠的开关区（标题行可点击展开/收起，带箭头图标）；通过 `⌘K` 调 `actions.openSettings()` 时自动展开并滚动到位。
- `apps/gui/src/features/panel/GroupSettings.tsx`（第 60 行）：将 `"成员间接力上限"` 改名为 `"自动协作上限"`（说明微调为 `"你未发言时，成员间最多连续沟通几轮；到了就暂停，等你说话再继续"`）。

## S7 出错之后看不到状态和下一步
结论: 做
理由: 2/10 提到，需划清边界：t07 是主动跑故意失败的测试，普通聊天内容提到测试失败**不应**自动标红（维持第 1 轮 R5 的克制原则，避免误报）；但 t05 的成员启动失败是真实的执行故障——`scheduler.rs:243` 发出的 `.event--danger` 系统消息目前只是静态纯文本，写着"在成员页重试即可继续"却无法点击；而且一旦 lead 移出了失败的临时助手，`MemberPage.tsx:61-74` 直接早退只显示"这个成员已经不在群里了"，把后台已经查到的 `runs` 日志完全隐藏了。补上直达操作与历史日志查看，改动很小但真正打通排障闭环。
改法:
- `apps/gui/src/features/chat/MessageRow.tsx`：对 `.event--danger` 失败系统消息提取出错成员名，在句末附轻量操作按钮 `"查看日志"`（`actions.setView("member", name)`）；若该成员仍在群内且 `status === "error"`，再附 `"重试"` 按钮（调用 `api.memberAction(groupId, name, "retry")`）。
- `apps/gui/src/features/members/MemberPage.tsx`（第 61–74 行）：当 `!m`（成员已离开群）时，保留顶部"这个成员已经不在群里了"提示，但**继续渲染下方已拉取的"最近运行"列表与 `RunLog`**，让用户事后也能看到临时助手为何失败。

## S8 当前所在的群在侧栏也显示橙色数字，像未读
结论: 做
理由: 虽仅 1/10（t04）提及，但符合所有群聊产品的通用直觉。查 `Rail.tsx:98-121`：`unread` 与 `mentioned` 都过滤了 `g.id !== active`，唯独 `waiting` 没过滤。老板正停留在当前群的对话页时，中栏已有琥珀消息框、右栏有"待你决定"卡片（右栏收起时群头栏按钮上也有琥珀数字），左侧群列表再挂一颗琥珀数字会显得重复，且被读成"未读角标没消"。改 1 行条件，只在切去其他群或切到看板/成员页时显示侧栏琥珀角标，不丢任何待办提醒又更安静。
改法:
- `apps/gui/src/app/Rail.tsx`：订阅 `view`（`useStore((s) => s.view)`），将侧栏琥珀角标条件改为 `waiting > 0 && (g.id !== active || view !== "chat")`。

## S9 键盘 Tab 时看不到焦点在哪
结论: 做
理由: 仅 1 位纯键盘用户（t08）测到，但核查代码确认是所有键盘用户必现的真实缺陷：① `shell.css:175-183` 的 `.rail-list` 设了 `overflow-y: auto` 且无内边距，会把 `.rail-item:focus-visible` 向外扩 4px 的 `--focus-ring` 裁掉上/左/右边缘；② `styles/focus.css` 只手工列了 11 个选择器，漏掉了 `.changes-file`、`<summary>`、链接等元素；③ 通过 `⌘K` 切到空看板后，原输入框被卸载，`DialogLayer` 关闭时焦点掉回 `document.body`，首按 Tab 的落点缺乏反馈。改动不大，能把已经获赞的键盘体验补齐。
改法:
- `apps/gui/src/styles/focus.css` 与 `app/shell.css`：① 在 `focus.css` 增加通用兜底 `:is(button, a, summary, [tabindex]:not([tabindex="-1"])):focus-visible`（排除已有独立焦点态的 `.input`/`.textarea`/`.composer-textarea`/`.seg button`）；② 对滚动容器内的整行按钮（`.rail-item`、`.changes-file`）使用内描边焦点框（`box-shadow: inset 0 0 0 2px var(--line-strong)`，与 `.run-row:focus-visible` 一致）或给 `.rail-list` 加 `padding: 4px`，避免焦点框被 `overflow` 裁切。
- `apps/gui/src/app/Palette.tsx`（或 `features/board/Board.tsx`）：经命令面板切换到 `board` 视图后，若焦点回落到 `document.body`，主动聚焦看板首张卡片或顶栏当前 `看板` 标签按钮，避免键盘焦点悬空。

## S10 diff 里长行看不全
结论: 做
理由: 虽仅打开 diff 的 t10 碰到（1/10），但查代码确认是 100% 必现的 CSS bug：任何宽度超过抽屉（约 516px）的 diff 代码行都会被右侧直接截断且无横向滚动条。根因是 `board.css:180-186` 的 `.sheet-body` 写了 `display: grid; overflow: hidden;` 却没写 `grid-template-columns: minmax(0, 1fr)`，导致 `<pre className="diff">`（内部 `.diff-line` 是 `white-space: pre`）把网格列撑到最长行宽度，自身不产生滚动条，再被 `.sheet-body` 的 `overflow-x: hidden`（`.changes-body` 只覆写了 `overflow-y: auto`）裁掉。纯 CSS 3 行即解。
改法:
- `apps/gui/src/features/board/board.css`：给 `.sheet-body` 补充 `grid-template-columns: minmax(0, 1fr);`（一并修复 `TaskSheet` 长代码块）。
- `apps/gui/src/features/changes/changes.css`：给 `.diff` 加 `min-width: 0; overflow-x: auto;`，给 `.diff-line` 加 `min-width: 100%; width: max-content;`（确保横向滚动时增删行的红绿高亮铺满整行）。

## S11 临时成员干完就离开，看板上留着已不在群里的名字
结论: 做
理由: 仅 t05 触发了多助手并行并离群（1/10），但"招临时助手 → 合并离群"是 Quattro 多成员协作的常规流程。卡片保留历史负责人名字本身正确（用于溯源），只是没有任何"已离群"标示，对照右侧成员栏会让人困惑。前端已有在群成员列表，几行代码就能标清，零后端改动、不影响活跃卡片视觉。
改法:
- `apps/gui/src/features/board/Board.tsx` 与 `TaskSheet.tsx`：用当前 `members` 判断 `assignee` 是否仍在群内；已离群时，在 `Board.tsx` 卡片负责人处加低对比态与 `title="${c.assignee}（已离开群）"`，在 `TaskSheet.tsx` 负责人行显示 `{card.assignee}（已离开群）`（并允许点击打开 `MemberPage` 查看其历史运行日志，与 S7 联动）。

## S12 消息下方的小图标没有文字
结论: 不做
理由: 仅 1/10（t06，另 t07 顺口提及）轻微反馈，且第 1 轮（R15）已明确决定不做。`MessageRow.tsx:48-61` 的三个幽灵按钮都配有原生 `title` 提示（"回复这条" / "复制" / "转成任务卡"），只是无头体验未悬停。给每条消息底部的快捷操作加常驻文字会让对话区变杂乱，违背克制、安静的界面规范。

---

## 检查代码时发现、用户本轮漏掉的重要问题

1. **普通消息的回复条用了琥珀色，违反"琥珀色只留给待你决定"规则**
   - `apps/gui/src/features/chat/composer.css:41-51` 给 `.reply-ctx` 写死了 `background: var(--signal-soft)`。老板点回复任意一条普通消息（甚至自己的消息）时，输入框顶部都会亮起琥珀底条；应默认使用中性底色（`var(--surface-sunken)`），仅当被回复消息是未决的 `ask` 时才用琥珀色。

2. **打开"改动"抽屉后，背后的右侧栏未设为 `inert`；非 git 目录有改动时提示语自相矛盾**
   - `apps/gui/src/app/App.tsx:122` 只写了 `inert={!panelOpen || openCard !== null}`，漏了 `|| openChanges`，打开改动抽屉时键盘 Tab 会穿透到抽屉后面的侧栏。
   - `apps/gui/src/features/changes/ChangesSheet.tsx:162-168` 在 `roots.length === 0` 时无条件显示"还没有哪一轮改过文件"，即便上面 `turns.length > 0` 已经列出了本轮改动文件，应按 `turns.length === 0` 区分文案。

3. **`⌘K` 命令面板漏掉了"改动"入口**
   - `apps/gui/src/app/Palette.tsx:39-45` 列了"对话 / 看板 / 群设置"，没有加入"改动"（`actions.showChanges(true)`），键盘用户无法通过命令面板打开改动抽屉（可随 S1 一并补上）。

4. **回复滚出首屏 200 条的旧"待你决定"时，输入框不显示引用条**
   - `apps/gui/src/features/chat/Composer.tsx:42` 的 `replyMsg` 只查 `s.messages[groupId]`，没有兜底查 `s.asks[groupId]`。当长对话里有一条较早的待决定滚出首屏 200 条后，在右栏点"回复 lead"不会出现回复引用条，但发出的消息仍会静默带上 `reply_to`，用户无从确认自己正在回复哪条决定。

5. **未安装的引擎被后台每 60 秒反复探测，且前端启动预拉取稳定触发 400 错误**
   - `crates/quattro/src/models.rs:65-75` 探测失败后不缓存失败状态，守护进程会每分钟持续尝试启动未安装的 CLI；同时 `apps/gui/src/features/members/models.ts:59-64` 启动时对三个引擎全量请求 `/api/engines/{engine}/models`（未安装返回 HTTP 400），导致只装了单个引擎的真实用户每次打开都会在控制台报错，且建群/招人时也看不出哪个引擎本机未安装。
