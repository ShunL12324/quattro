# 第 1 轮体验报告评审（Carbon）

## R1 做完之后看不到改了什么
结论: 做
理由: 7/10 用户命中、2 人标为严重，是本轮最核心的信任缺口。老板把活交给 AI 团队后，不看过程可以，但验收结果（改了哪些文件、diff 是什么、能否直接打开产物）是拍板合并或放心交付的前提。当前后端（`crates/quattro/src/api.rs`）完全没有 git 变更接口，前端 `TaskSheet.tsx` 也未实现设计稿已规划的“变更”标签；且小需求由 lead 直接处理时不建卡（5/7 命中者属于无卡场景），所以变更入口不能只藏在卡片详情里。改动集中在新增一个只读 git 接口与复用现有 `.sheet` / `.files` 样式，成本可控、收益极高。
改法:
1. `crates/quattro/src/api.rs`：新增只读接口 `GET /api/groups/{g}/changes`（可选 `?branch=`），在 `group.cwd` 执行 `git status --porcelain` 与 `git diff HEAD` 返回未提交文件列表及 diff；若工作区干净则返回最近一次提交（`git show --stat --patch HEAD`）或指定分支相对 `main` 的 diff。
2. `apps/gui/src/app/GroupHeader.tsx` + 新增轻量 `ChangesSheet.tsx`（复用 `.sheet` 抽屉与 `chat.css` 已有的 `.files` / `.file-row` 样式）：在群头部栏右侧放一个安静的“变更”按钮（带 `branch` 图标，有改动时显示文件数），点开即可看当前工作区/最近提交的改动文件与统一 diff；桌面端（`inTauri`）附带“打开目录”按钮（调用 `@tauri-apps/plugin-opener` 的 `openPath(group.cwd)`），方便直接打开 `index.html` 等产物。
3. `apps/gui/src/features/board/TaskSheet.tsx`：在分段控件补上“变更”标签，按卡片正文或约定分支 `q/<id>-*` 调同一接口展示该卡 diff。

## R2 干活期间看不到进度
结论: 做
理由: 5/10 用户命中（t07 标为严重）。核查代码发现一个确定性逻辑缺陷：`playbook.md` 要求成员收到老板消息先回一句（如“收到，先看一下”），而 `apps/gui/src/lib/store.ts` 的 `typingFor` 一旦检测到该成员在本轮发过任何消息（`!spoke.has(n)` 为假），就会立刻把“正在输入”提示撤掉——导致后面真正干活的 60–90 秒里，对话区完全没有任何工作迹象；同时 lead 派活给其他成员（`a`/`b`/`c`）时，`typingFor` 只认老板直接唤醒的人，同样什么都不显示。遵循“默认安静、看进展不看过程”的原则，不应把底层命令刷进聊天流，但必须保持“有人在干活”的存活反馈，并让已有的成员运行详情页（`MemberPage`）可被发现。成本极低。
改法:
1. `apps/gui/src/lib/store.ts`（`typingFor`）与 `apps/gui/src/features/chat/Typing.tsx`：只要群内有成员处于 `status === "working"` 就保留输入框上方的状态行（不再因中途发过“收到”而提前消失）；尚未发言时显示“XXX 正在输入”，已回话仍在执行或由队友接力执行时显示“XXX 正在处理”，点击名字可直接跳到该成员的 `MemberPage` 查看实时 `activity` 和运行日志。
2. `apps/gui/src/features/panel/Panel.tsx`：成员格子 `status === "working"` 时更新悬停提示为 `名字 · 正在处理（点击查看详情）`；并在右侧栏“待你决定”下方展示 `status === "doing"` 的推进中卡片简表（标题 + 阶段点 + 负责人，点击打开 `TaskSheet`），对齐侧栏“看任务走到哪一步”的定位。

## R3 建群后焦点停在侧栏"+"，打的字被劫持
结论: 做
理由: 1/10（唯一的全键盘用户 t08）命中，但对所有键盘用户是 100% 必现的严重陷阱。根因在 `NewGroup.tsx` 与 `Dialog.tsx`：`NewGroup` 先 `await actions.open(g.id)` 再调用 `onClose()`，`<dialog>` 关闭时浏览器默认把焦点还给触发它的侧栏“新建群 +”按钮，此时盲打遇到空格就会重新打开建群弹窗并把后续文字填进目录框。几行代码即可彻底修掉。
改法: `apps/gui/src/app/NewGroup.tsx` 建群成功后先调用 `onClose()` 关闭 `<dialog>`，再切换群并在下一帧聚焦聊天框；同时在 `apps/gui/src/features/chat/Composer.tsx` 中当 `groupId` 切换且当前无打开的 `dialog[open]` 时自动 `input.current?.focus()`。

## R4 看板是空的，且没有任何说明
结论: 做
理由: 3/10 直接命中（t07 标为严重），另 t05 相关。产品规则是 lead 负责分流：一句话能做完的小事直接做，不建卡是合理且安静的设计，不应为了填满看板强迫小任务建卡。问题在于 `Board.tsx` 当 `cards.length === 0` 时只渲染三列 `0` 和大片空白，没有任何预期说明，让用户误以为漏记或坏了；同时有卡时（t05）卡片详情缺少分支展示且偶有未合并就标 `done`。改动极小。
改法:
1. `apps/gui/src/features/board/Board.tsx`：当 `cards.length === 0` 时，在看板区居中展示一句安静的空状态说明：“还没有任务卡。简单需求由 lead 直接处理；拆给成员或分步推进的任务会出现在这里。”
2. `crates/quattro/prompts/guide-board.md`：明确代码类卡片须在合并进主分支并清理 worktree 后才由 lead 移入 `done`（合并前保持 `doing` + `+review`），让“已完成”语义与已交付/已合并严格一致。

## R5 失败没有醒目的状态
结论: 不做
理由: 仅 1/10（t07）命中，且场景是用户主动要求 lead“写并运行一个会 `exit 1` 的 `fail.sh`”。从任务层面看，lead 准确完成了用户的指令并如实汇报退出码为 1，成员轮次本身并未失败。代理在日常编码中（如 TDD 先跑红测、`grep` 无匹配）内部命令返回非 0 是正常过程；若把单条子命令非 0 退出码渲染成聊天区的红色失败状态，会严重违背“默认安静、异常才响、看进展不看过程”的产品原则并制造大量误报。真正的轮次失败和任务受阻已有红色 `.event--danger`、卡片 `+blocked` 旗标及 `MemberPage` 的“上一轮出错，可重试”；至于查看具体执行命令和输出，入口可发现性已在 R2 解决（日志可读性见文末补充）。

## R6 新建群弹窗：模型旁"默认"角标被裁切、错位
结论: 做
理由: 9/10 用户命中，几乎人人第一眼看到（新建群弹窗与群设置均受影响）。根因在 `apps/gui/src/styles/controls.css`：`.select-value` 与 `.menu-item .nm` 设了 `overflow: hidden`，而 `.select-tag` 写了 `align-self: flex-start; transform: translateY(-4px);`，把角标往上顶出了单行文字盒的上沿，导致上半截被直接裁掉。纯 CSS 小改，立刻提升精致度。
改法: `apps/gui/src/styles/controls.css`（及 `Select.tsx`）：去掉 `.select-tag` 的 `align-self: flex-start` 和 `transform: translateY(-4px)`，改为与模型名垂直居中的小圆角胶囊（`font-size: 11px; line-height: 1; padding: 3px 6px;`）；在 `Select.tsx` 中用 `<span className="truncate">` 包裹 `label` 文本，保证长模型名省略时既不挤掉也不裁切右侧角标。

## R7 新建群弹窗："负责人"标题孤立、看不出管着哪几项
结论: 做
理由: 9/10 用户命中。核查 `NewGroup.tsx` 与 `overlays.css`：`.dialog-body` 全局 `gap: 18px` 叠加 `.dialog-sec` 的 `margin-top: 4px; padding-top: 14px`，在“群名”与“负责人”之间撑出了 36px 空白；且分割线用了 `--line-faint`（`#343434`），在弹窗底色 `--surface-overlay`（`#363636`）上几乎隐形，导致“负责人”三个字悬在半空，像没加载完的数据块；此外 `stages` 图标在 14px 下两个 `0.25px` 半透明点几乎看不见，只剩一短横。改动很小，能彻底消除建群时的困惑。
改法:
1. `apps/gui/src/app/NewGroup.tsx` + `apps/gui/src/styles/overlays.css`：把“负责人”标题与 `<SetupFields />` 包进同一个分组容器（紧凑间距 `gap: 12px`），分割线改用可见的 `var(--line)`；标题改为 `负责人 · lead` 并在右侧或下方附一句浅色短说明 `自动创建，接手需求并按需招人`。
2. `apps/gui/src/design/lib/icons.js`（或 `setup.tsx`）：加大 `stages` 图标在 14px 下的圆点半径/不透明度，使其不再像孤立短横线。

## R8 同一个决定出现 2–3 次，处理后没有"已处理"标记
结论: 做
理由: 4/10 用户命中，直接影响核心的老板拍板体验（`quattro ask`）。核查代码定位到三处具体原因：（1）`playbook.md` 写着“老板发话 ⇒ 必须在聊天里回复”，没说明 `quattro ask` 本身就会发到聊天里，导致 lead 先 `quattro say` 一遍方案紧接着又 `quattro ask` 一遍几乎相同的内容；（2）`MessageRow.tsx` 在老板回复后直接移除 `msg--needs` 和 `<Flag kind="needs" />`，没有任何“已答复”痕迹（而设计稿 `design/js/pages/main.js` 原本就有“已答复”态）；（3）右栏 `Panel.tsx` 用 `previewText` 把换行全压成空格并做 5 行截断，导致 A/B/C 选项在右栏看不全。三处都是极小改动。
改法:
1. `crates/quattro/prompts/playbook.md`（SPEAK 与 ESCALATION 节）：明确 `quattro ask` 本身就是发往聊天的回复，需要老板拍板时直接发一条 `quattro ask`，不要先 `quattro say` 重复铺垫同一件事。
2. `apps/gui/src/features/chat/MessageRow.tsx` + `apps/gui/src/styles/gauge.css`：当 `m.kind === "ask" && !needs` 时，在消息头部渲染中性灰色的已处理胶囊（`<Icon name="check" size={12} /> 已答复`，不使用琥珀色），多条决定合并回复后也能逐条看清均已答复。
3. `apps/gui/src/features/panel/Panel.tsx` + `panel.css`：右栏 `.needs-text` 保留段落换行（不再把换行压成单行空格）并放宽行数上限（如 8–10 行或卡片内滚），确保 A/B/C 选项能读全。

## R9 消息里的任务标签和术语难懂
结论: 做
理由: 3/10 用户命中。核查 `Markdown.tsx` 与 `chat.css`：消息里的 `#1` 任务芯片使用 `<Pips bare />`，渲染成三个 `4px` 的小圆点，已完成时显示为 `••• #1 标题`，视觉上几乎等同于省略号，且芯片底色 `--surface-sunken` 与行内代码相近、无边框，看不出能点。同时 `playbook.md` 要求消息附带 `#card-N`、branch 等信息，却没区分“成员间协作”与“向老板汇报”，导致对不懂 git 的用户也满口 `worktree`、`flag review`。改动成本极低。
改法:
1. `apps/gui/src/features/chat/Markdown.tsx` + `chat.css`：`.taskref` 内将难辨认的 4px `<Pips bare />` 换为清晰的 12px 阶段图标（`stage-queued` / `stage-active` / `stage-done`），加 `1px solid var(--line-faint)` 细边与悬停态提示“点击查看任务卡”。
2. `crates/quattro/prompts/lead.md`：在向老板汇报规则中补半句——对 `@boss` 用自然的结果语言，不要暴露 `flag review`、`quattro card`、`worktree` 等内部机制术语（除非老板主动问分支或 git 细节）。

## R10 工作目录显示得和输入的不一样，且被截断
结论: 做
理由: 6/10 用户命中。根因在 `crates/quattro/src/app.rs` 第 93 行：`create_group` 调用了 `std::fs::canonicalize(cwd)`，在 macOS 上会把 `/var/...`、`/tmp/...` 等符号链接解析成 `/private/var/...`，在任何系统上都会把用户的软链路径改写成陌生路径；同时 `Field.tsx` 的单行 `<input>` 没有 `title` 悬停全文提示。改法非常轻量。
改法:
1. `crates/quattro/src/app.rs`：校验目录存在且为文件夹（`std::fs::metadata` + `is_dir()`），用 `~` 展开 + `std::path::absolute` 规范化路径，保留用户输入的符号链接路径而不做 `canonicalize` 解引用（仅在 Windows 需要时去除前缀）。
2. `apps/gui/src/ui/Field.tsx` 与 `apps/gui/src/app/NewGroup.tsx`：给单行 `<input>` 加上 `title={v}`，悬停即可看完整路径。

## R11 群设置里的说明看不懂或让人不安
结论: 做
理由: 2/10 用户命中，且直击谨慎型用户（t10）的安全感。“不是硬限制”本意是解释并行 worktree 建在相邻目录，却让用户担心 AI 会去乱改电脑上的其他文件；“成员间接力上限 · 互相唤醒多少次”则是调度器内部视角。改两句文案零成本。
改法: `apps/gui/src/features/panel/GroupSettings.tsx`：将“主要工作目录”说明改为 `项目的根目录（并行任务会在相邻目录创建独立工作区）`；将“成员间接力上限”说明改为 `你发话后，成员之间最多自动协作多少轮（防死循环，你一发言就重置）`。

## R12 新建群弹窗：误点"取消"丢失输入；"建群"与"新建群"相近
结论: 不做
理由: 2/10 命中（轻微），且 10/10 用户都顺利完成了建群。在模态弹窗里点“取消”清空未提交草稿符合桌面软件通用预期——如果保留草稿，像 t08 那样误触弹窗打进去的错字反而会在下次打开时残留；主按钮“建群”（高对比实心底）与“取消”（无底幽灵按钮）视觉层级已经明确区分。

## R13 键盘：没有聚焦输入框的快捷键，新建群没有快捷键
结论: 以后
理由: 仅 1/10（t08，轻微）命中。t08 需要连按 4 次 `Shift+Tab` 的主因其实是 R3 的焦点劫持 bug；R3 修好后，建群和切换群都会自动聚焦聊天输入框，且现有的命令面板（`⌘/Ctrl+K`）已内置“新建群”键盘入口。全局快捷键体系可留待后续统一设计，避免零散加键与浏览器/系统快捷键冲突。

## R14 弹窗刚打开时分段控件没有选中态，稍后才出现
结论: 做
理由: 虽仅设计师 t04（1/10）抓到了第一帧，但核查代码确认这是所有 `<Dialog>` 内 `<Seg>` 100% 必现的渲染时序 bug：在 React 中子组件 `Seg` 的 `useLayoutEffect` 先于父组件 `DialogLayer` 的 `dialog.showModal()` 执行，此时 `.dialog-layer:not([open])` 为 `display: none`，导致 `btn.offsetWidth` 测出来是 `0`，滑块宽度被设为 `0px`；随后 `DialogLayer` 打开弹窗触发首次 `ResizeObserver` 回调时，`Seg.tsx` 第 107 行的 `if (last && size !== last)` 又因 `last === ""` 把这次尺寸变化直接忽略了，直到异步模型列表返回触发重绘才恢复高亮。两行代码即可修好，符合“精致、可交互即顺滑”的要求。
改法: `apps/gui/src/ui/Seg.tsx`：在 `ResizeObserver` 回调中，若初始测量时滑块宽度为 0（`edges.current.r <= edges.current.l` 且容器现已有尺寸），立即调用 `place(false)` 补齐定位。

## R15 消息下方的快捷操作图标没有文字
结论: 不做
理由: 1/10 命中（轻微，且因测试者通过命令行驱动浏览器未触发悬停）。`MessageRow.tsx` 的三个幽灵操作按钮已有明确的 `title` 悬停提示（“回复这条”“复制”“转成任务卡”）；若在每条消息下方常驻文字标签，会破坏对话流的安静与呼吸感。

## R16 1024 宽时拥挤，决定卡在中栏和右栏重复
结论: 不做
理由: 1/10 命中（轻微）。`tokens.css` 已对左右栏做了 `clamp()` 缩放（1024 宽下中间对话区仍保留约 552px），且群头部已有带琥珀计数的侧栏收起按钮（`⌘/Ctrl+\`）。决定事项同时出现在对话流（保留上下文）与右侧栏（置顶收件箱，防滚走漏看）是刻意的核心设计，其他多位用户明确给出了正面评价；R8 修掉聊天区重复发两条的问题后，冗余感也会显著下降。

## R17 消息从透明的输入框边缘透出来，读起来乱
结论: 不做
理由: 老板已定的设计规则（输入框外围透明悬浮、消息在其下方滚动），不在讨论范围内。

## R18 发出第一条消息后，内容贴在底部、上方一大片空白
结论: 不做
理由: 1/10 命中（轻微，用户自己也注明“没有特别预期”）。`.chat` 采用 `justify-content: flex-end` 让首条消息紧贴底部输入框上方，视线和光标无需在窗口顶底之间大幅跳动，是桌面聊天应用的成熟布局。

---

## 代码核查中发现但用户未报的重要问题

1. **新建群引导填 `~/...` 但后端不展开 `~`，且群设置改目录完全不校验**（`apps/gui/src/app/NewGroup.tsx:75`、`crates/quattro/src/app.rs:93,114`）：新建群目录输入框的 `placeholder` 写着 `~/projects/…`，但 `app.rs::create_group` 直接调 `std::fs::canonicalize` 并不会展开 `~`（`Cargo.toml` 已引入 `dirs` 却未使用），用户真按提示输入 `~/...` 会直接报错失败；而 `app.rs::update_group` 修改 `cwd` 时既未展开也未校验目录是否存在，填错路径会静默写入数据库，导致后续成员唤醒启动进程时直接失败。
2. **老板 `@其他成员` 发言会误清空 lead 的“待你决定”，导致 lead 永久挂起**（`crates/quattro/src/store.rs:456`、`apps/gui/src/lib/store.ts:320`）：当 lead 发起了未答复的 `quattro ask` 时，如果老板没有点“回复”而是直接在输入框发了一条 `@fe 顺手改一下样式`（`reply_to == null`），`app.rs::route` 只会唤醒 `fe` 而不会唤醒 `lead`；但前后端的 `waitingOnBoss` / `boss_waiting` 只要看到 `sender == 'boss' && reply_to == null` 就把所有待决事项一并清零——结果“待你决定”消失了，lead 却永远收不到答复。应仅在该老板消息实际路由给了 `lead`（未 `@` 特定他人，或含 `@lead` / `@all`）时才消掉未绑定 `reply_to` 的 `ask`。
3. **daemon 系统消息全为硬编码英文，且成员出错时侧栏无异常态、聊天无“重试”按钮**（`crates/quattro/src/app.rs:247,260`、`scheduler.rs:101,220`、`Panel.tsx:46`、`MessageRow.tsx:108`）：招募成员、移出成员、接力触顶暂停、轮次失败 4 类 `system_message` 全是英文，在全中文界面中很突兀；同时当成员 `status === "error"` 时，右侧成员网格没有任何红色异常标记，聊天区的红色失败事件也缺少设计原则（`principles.js`）规定的内联“重试”按钮。
4. **成员页“最近运行”展开后是原始 `stream-json` 长行 JSON，人类无法阅读**（`crates/quattro/src/scheduler.rs:298`、`apps/gui/src/features/members/MemberPage.tsx:199`）：`output.log` 直接写入了引擎标准输出的原始 JSON 事件流（含完整系统提示词、转义文本和底层元数据），用户在成员页点开运行记录只能看到成片的原始 JSON。应将日志按事件格式化为可读的命令/工具调用与输出摘要（或由接口返回解析后的可读文本）。
