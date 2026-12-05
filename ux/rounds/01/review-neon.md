# 第 1 轮 UX 评审（neon）

## R1 做完之后看不到改了什么
结论: 做
理由: 7/10 首次用户踩中（2 人标严重），这是"敢不敢把项目交给 AI 团队"的信任闭环；没有核对入口，用户只能盲信 lead 转述。但 Quattro 是群聊协作工具而非 IDE，不需要内嵌代码编辑器或网页预览，只需一个克制、只读的改动查看入口即可低成本解掉核心焦虑。
改法:
- `crates/quattro/src/api.rs`：新增只读接口 `GET /api/groups/{g}/changes`，在 `group.cwd` 执行 `git status --short`、`git diff`（及工作区干净时最近一次提交的 `git show --stat` / `git diff HEAD~1..HEAD`），非 git 目录返回近期改动文件列表。
- `apps/gui/src/app/GroupHeader.tsx`（或右侧 `Panel.tsx`）新增轻量"改动"入口按钮，点击滑出类似 `TaskSheet` 的只读抽屉，列出变更文件与 unified diff；桌面版（`inTauri`）提供"在文件夹中打开"按钮（复用 `@tauri-apps/plugin-opener`）。

## R2 干活期间看不到进度
结论: 做
理由: 5/10 人踩中（t07 标严重），且**后端其实已经实时解析工具步骤并写入 `member.activity` 通过 SSE 推送**（`engine.rs` → `scheduler.rs` → `Event::Member`），只是对话区完全没用上；而且 `store.ts` 的 `typingFor()` 在 lead 先回一句"收到"后就会把状态行隐藏（`!spoke.has(n)`），导致随后 1–2 分钟看起来完全静止。改动成本很低，用单行静默更新既解焦虑又不破坏"默认安静"的对话流。
改法:
- `apps/gui/src/lib/store.ts`：调整 `typingFor()`，不再因成员发过"收到"就隐藏，改为直接返回当前群内所有 `status === "working"` 的成员（保留 boss 刚发言瞬间 lead 尚未切到 working 的兜底）。
- `apps/gui/src/features/chat/ChatView.tsx` 与 `Typing.tsx`：向 `Typing` 传 `Member[]`；单人工作时把 `m.activity` 简化展示在同一行（如将 `starting` 映射为"准备中"，将 `Read`/`Edit`/`Bash` 等步骤截断显示在名字后）；多人并行时显示"lead、a 等 N 人工作中"，并在 `Panel.tsx` 成员格的 `title` 中展示各自 `m.activity`。

## R3 建群后焦点停在侧栏"+"，打的字被劫持
结论: 做
理由: 虽然只有 1 位纯键盘用户测到，但这是所有键盘用户 100% 必现的确定性故障。根因在 `ui/Dialog.tsx:21` 原生 `<dialog>.close()` 会把焦点退回打开它的侧栏 `+` 按钮，而 `Composer.tsx` 切群/挂载后没有接管焦点。改动仅数行，零风险。
改法:
- `apps/gui/src/features/chat/Composer.tsx`：在 `useEffect(..., [groupId])` 中，当不存在 `dialog[open]` 时自动聚焦 `input.current?.focus()`。
- `apps/gui/src/app/NewGroup.tsx`：建群成功后先 `onClose()` 关闭 `<dialog>` 再切群，或在关闭后下一帧（`requestAnimationFrame`）显式将焦点移入 `.composer-textarea`，覆盖原生 `<dialog>.close()` 的焦点回退。

## R4 看板是空的，且没有任何说明
结论: 做
理由: 3/10 人看到三列全 0 的纯黑空槽且没有任何解释（t07 标严重），容易误以为看板坏了；另外 t05 暴露了"未合并就标已完成"的状态偏差。产品上应坚持简单问答不建卡（保持安静），但空看板必须一句说清用途，同时收紧 `done` 仅代表已合并/已交付的约束，成本极低。
改法:
- `apps/gui/src/features/board/Board.tsx` 与 `board.css`：当 `cards.length === 0` 时，在看板区渲染简洁的居中空状态说明（如："还没有任务卡。需要拆解或多人协作的任务，lead 会自动建卡；也可以把聊天消息转成任务卡。"），替代三列死黑的 `.col-empty`。
- `crates/quattro/prompts/lead.md` 与 `guide-board.md`：明确写清"涉及实际改代码/文件的任务应建卡跟踪，纯问答不建卡"；并强调未合入或未确认交付前不可把卡片移到 `done`（保持 `doing` + `review`）。

## R5 失败没有醒目的状态
结论: 做
理由: 1/10（运维角色）标严重。需要划清产品边界：**不应**对对话里任何提及非零退出码的普通消息自动标红（TDD 红灯、探测命令或 t07 主动跑 `fail.sh` 都可能 exit 1，误报会破坏"默认安静"与"中性灰"视觉纪律）；但目前确实存在两处真实短板：① 成员轮次真正报错（`status === "error"`）时右栏成员格毫无状态提示，系统报错消息还是英文；② 成员详情页"最近运行"里的日志直接吐原始 `stream-json` JSONL，人根本看不懂执行了哪些命令和输出。把这两处补齐即可低成本满足排障诉求。
改法:
- `apps/gui/src/features/panel/Panel.tsx` 与 `styles/gauge.css`：在成员名称旁除了 `working` 的 `<WorkDot />`，对 `status === "error"` 补一个克制的红点状态提示（含 `title="上一轮出错"`）。
- `crates/quattro/src/scheduler.rs:222`：将轮次失败的系统消息改为中文（如 `"{name} 这一轮执行失败：{why}。未处理的消息已保留，发消息或重试可继续。"`），让 `MessageRow.tsx` 的 `.event--danger` 风格与中文界面统一。
- `crates/quattro/src/api.rs`（`run_log`）或 `apps/gui/src/features/members/MemberPage.tsx`：对运行日志里的 `stream-json` 行做轻量格式化，默认提取可读的工具调用命令、简要输出与错误信息展示（保留切换查看原始日志的选项）。

## R6 新建群弹窗：模型旁"默认"角标被裁切、错位
结论: 做
理由: 9/10 人一眼撞见（且群设置里的模型下拉同样复现），出现在用户打开产品的第一个弹窗里，极其影响精致感。根因明确：`controls.css` 给 `.select-tag` 写了 `align-self: flex-start; transform: translateY(-4px)`，而父容器 `.select-value` 与 `.menu-item .nm` 均设置了 `overflow: hidden`，导致角标上半截被直接裁掉。纯 CSS 改动，成本几乎为零。
改法:
- `apps/gui/src/styles/controls.css`（`.select-tag`，第 488–500 行）：移除 `align-self: flex-start` 与 `transform: translateY(-4px)`，改为垂直居中行内胶囊（`align-self: center; padding: 2px 6px; font-size: var(--text-2xs); margin-left: 4px;`）。
- `apps/gui/src/ui/Select.tsx`（第 176–185 行）与 `controls.css`：将模型名包在带 `min-width: 0; overflow: hidden; text-overflow: ellipsis;` 的 `<span>` 中，防止超长模型名把右侧"默认"角标挤出容器。

## R7 新建群弹窗："负责人"标题孤立、看不出管着哪几项
结论: 做
理由: 9/10 人困惑，甚至有人以为该栏加载失败。根因是 `.dialog-body` 统一 `gap: 18px`，`.dialog-sec` 顶距叠加后与"群名"拉开 36px，下面又和"引擎"隔开 18px，视觉上像一个空字段而非分组标题；且 14px 下的 `baton` 图标像小斜线、`stages` 图标像一小段横线。布局与图标微调成本很低，能立刻拉高首屏弹窗的清晰度与精致度。
改法:
- `apps/gui/src/app/NewGroup.tsx` 与 `apps/gui/src/styles/overlays.css`：把"负责人"标题与 `<SetupFields />` 收进同一个分组容器（分组内 `gap: 12px`，可用柔和的底色块或细边框包裹，让引擎/模型/推理强度的归属一目了然），并在标题旁加一句极短副说明（如 `负责人 · 拆解任务与协调团队`）。
- `apps/gui/src/app/NewGroup.tsx`、`apps/gui/src/features/members/setup.tsx`（或 `design/lib/icons.js`）：把"负责人"图标换为 14px 下辨识度更高的 `person`（或加粗/调大 `baton`），把"推理强度"图标换成 `filter` / `dial` 或调整 `stages` 在小尺寸下的描边比例，避免缩成细线。

## R8 同一个决定出现 2–3 次，处理后没有"已处理"标记
结论: 做
理由: 4/10 人踩中，直接影响 Quattro 核心的 `quattro ask` 决策体验。右栏"待你决定"是跨长对话的快速入口（多人称赞），应该保留；真正让人出戏的是三点：① lead 先 `quattro say` 讲一遍方案，又 `quattro ask` 重复发一遍；② 老板回复后，聊天里那条 `kind === "ask"` 高亮直接消失，没有任何"已处理"反馈，导致一次回三条时心里没底；③ 右栏卡片 5 行截断太短看不全选项。三处改法都很轻，且完全遵守"琥珀色只留给待你决定、处理后归于中性灰"的规范。
改法:
- `crates/quattro/prompts/playbook.md` 与 `lead.md`：明确写明 `quattro ask` 本身即群聊回复，**不要**先用 `quattro say` 讲一遍方案再发一条重复的 `quattro ask`；同一任务开工前的关联澄清问题合并为一次 `quattro ask`，避免连发多条。
- `apps/gui/src/features/chat/MessageRow.tsx` 与 `styles/gauge.css`：当 `m.kind === "ask" && !needs`（已回答的决定）时，在消息头部渲染一个低对比中性灰标签（如带勾选图标的 `已处理`，不用琥珀色），回复后用户能立刻看到对应的待决消息全部转成"已处理"。
- `apps/gui/src/features/panel/panel.css`（`.needs-text`，第 190–197 行）：放宽 `-webkit-line-clamp`（如从 5 行放宽到 8 行），让常见 A/B/C 选项在右栏基本能看全。

## R9 消息里的任务标签和术语难懂
结论: 做
理由: 3/10 人踩中（覆盖 PM、技术负责人、学生）。检查代码发现 `Markdown.tsx:50` 在 `.taskref` 里渲染了 4px 三点 `<Pips bare />`，任务完成后变成三个小圆点 `•••`，既看不出含义也看不出按钮可点；同时 agent 直接把内部工作流术语（`worktree`、`flag review`）抛给非研发老板，拉高了理解门槛。改芯片视觉 + 调 prompt 语气，成本很低。
改法:
- `apps/gui/src/features/chat/Markdown.tsx` 与 `apps/gui/src/features/chat/chat.css`：将 `.taskref` 里的 4px `<Pips bare />` 换成辨识度更清晰的阶段小图标（`stage-queued` / `stage-active` / `stage-done`），给 `.taskref` 加细微轮廓（`box-shadow: inset 0 0 0 1px var(--line-faint)`）和清晰 `title="查看任务 #N"`，让人一眼看出是可点击的任务芯片。
- `crates/quattro/prompts/playbook.md` 与 `lead.md`：在面向 `@boss` 沟通的规则中补充——对老板汇报用日常自然语言讲清结果与待选方案，避免直接输出 `flag review`、`worktree` 等内部术语（分支/提交号可简短附在末尾或写入任务卡正文）。

## R10 工作目录显示得和输入的不一样，且被截断
结论: 做
理由: 6/10 人注意到，对谨慎用户还会触发"是不是改错目录了"的怀疑。根因在 `crates/quattro/src/app.rs:93` 调用 `std::fs::canonicalize` 强制展开了符号链接（如 macOS `/var` → `/private/var`），而 `ui/Field.tsx` 里的 `<input>` 又没加 `title` 悬停提示，窄侧栏里截断后完全看不到完整路径。改动很小。
改法:
- `crates/quattro/src/app.rs`（`create_group` 与 `update_group`）：验证目录存在且为目录，展开开头的 `~` 并将相对路径转为绝对路径（`std::path::absolute` + 词法规范化），**不再用 `std::fs::canonicalize` 解开符号链接**，保留用户输入的路径形式。
- `apps/gui/src/ui/Field.tsx`（第 57–66 行）：给单行 `<input>` 加上 `title={v}`，使长路径悬停即可看全；必要时在 `GroupSettings.tsx` 路径框旁增加一键复制或打开目录的小图标按钮。

## R11 群设置里的说明看不懂或让人不安
结论: 做
理由: 2/10 人提到，其中"不是硬限制"在没有解释边界的情况下直接放大了谨慎用户对 AI 乱改文件的恐惧，"成员间接力上限"的"接力"也是内部黑话。纯 2 行文案改动，几乎零成本。
改法:
- `apps/gui/src/features/panel/GroupSettings.tsx`（第 50、60 行）：
  - "主要工作目录"说明改为："成员默认在此目录开始工作（非沙盒隔离，成员拥有本机命令行读写权限）"。
  - "成员间接力上限"标题改为"自动协作轮数上限"，说明改为："你未发言时，成员间最多连续互相唤醒的次数；达到后会暂停，等你发言再继续"。

## R12 新建群弹窗：误点"取消"丢失输入；"建群"与"新建群"相近
结论: 不做
理由: 仅 2/10 人轻微提及（其中 t06 只在过程里顺带一提）。一个只填 1 个必填项（工作目录）的轻弹窗，点"取消"直接关闭不弹二次确认是符合直觉的桌面常规行为；加二次确认或草稿缓存反而打扰绝大多数正常用户。按钮方面主按钮已是高对比实心白底、取消是幽灵按钮，视觉区分已足够清晰（若改 R7 时顺手把"建群"二字微调为"创建"也可，但不必为此单独立项或改取消逻辑）。

## R13 键盘：没有聚焦输入框的快捷键，新建群没有快捷键
结论: 做
理由: 虽然只有 1 位纯键盘用户提到，但 Quattro 已经有 `⌘/Ctrl+K` 和 `⌘/Ctrl+\` 快捷键体系，面向开发者用户补齐 `⌘/Ctrl+N`（新建群）与 `/`（聊天页快速聚焦输入框）非常顺手，代码量不到 20 行，不增加任何界面视觉负担。
改法:
- `apps/gui/src/app/App.tsx` 与 `Rail.tsx`：将新建群弹窗开关统一收口（避免 `App.tsx` 和 `Rail.tsx` 各挂一份 `NewGroup`），在全局 `keydown` 监听 `(e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n"` 打开新建群弹窗，并在 `+` 按钮 `title` 与 `Palette.tsx` 补上快捷键提示。
- `apps/gui/src/features/chat/Composer.tsx`：监听全局 `keydown`，当无弹窗打开、焦点不在 `input`/`textarea`/`[contenteditable]` 且无修饰键按下 `/` 时，`preventDefault()` 并聚焦 `input.current`。

## R14 弹窗刚打开时分段控件没有选中态，稍后才出现
结论: 做
理由: 虽仅对动效敏感的设计师 t04 抓到，但经查代码这是 100% 必现的组件 bug：React 子组件 `Seg` 的 `useLayoutEffect` 先于父组件 `DialogLayer` 的 `dialog.showModal()` 执行，此时 `<dialog>` 处于 `display: none`，`Seg` 测得按钮宽度为 0、滑块宽为 0；随后弹窗显示、`ResizeObserver` 首次回调因 `if (last && size !== last)` 被跳过，滑块一直不可见直到下一次不相关的 re-render 才突然闪出。修复仅几行，所有弹窗（新建群、添加成员）一并受益。
改法:
- `apps/gui/src/ui/Seg.tsx`（第 52–57、103–112 行）：当 `place()` 测得 `r2 <= l2` 时不写入有效状态；在 `ResizeObserver` 回调中，若当前滑块尚未就位（`edges.current.r <= edges.current.l`）且 `entry.contentRect.width > 0`，立即调用 `place(false)`，确保弹窗打开首帧即显示选中滑块且后续弹簧动画不受打断。

## R15 消息下方的快捷操作图标没有文字
结论: 不做
理由: 仅 1/10 人提及（轻微），且 `MessageRow.tsx:48-61` 的三个幽灵按钮已经配有原生 `title` 提示（"回复这条" / "复制" / "转成任务卡"），用户只是没有悬停。给每条消息的幽灵操作条加上常驻文字会让对话区变杂乱，违背克制、精致的视觉规则。

## R16 1024 宽时拥挤，决定卡在中栏和右栏重复
结论: 以后
理由: 仅 1/10 人在刻意缩窄到 1024×700 时遇到（轻微）。当前 `--rail-w` 与 `--panel-w` 已经做了 `clamp` 缩放（1024 宽下聊天区约 552px），且右栏已有 `⌘\` 折叠按钮和折叠态的琥珀角标。t09 觉得挤的主要诱因是 R8（连发 3 张待决卡 + 重复发消息）和 R10（路径截断），先把 R8/R10 修掉即可明显缓解；如果现在简单粗暴地在 1024px 默认收起右栏，反而会让小屏首次用户看不到成员和群设置。等后续做专门的窄窗响应式（如 < 1080px 右栏改为抽屉浮层）时统一处理更稳妥。

## R17 消息从透明的输入框边缘透出来，读起来乱
结论: 不做
理由: 老板已明确拍板“输入框外围透明、消息在其下方滚动”，不属于待讨论范围；且仅 1/10 人提及（轻微）。核对代码 `ChatView.tsx:41-51` 已通过 `--dock-h` 给滚动区底部预留了完整高度，停在底部时最新消息不会被输入框遮挡，透出仅发生在主动回滚看历史消息时。

## R18 发出第一条消息后，内容贴在底部、上方一大片空白
结论: 不做
理由: 仅 1/10 人顺口提及且本人写明“没有特别预期”。`.chat` 使用 `justify-content: flex-end` 让消息紧贴底部输入框是现代群聊产品的常见做法，发完第一条消息后视线留在输入框附近即可看到回复，不必在窗口顶部和底部之间来回扫视。

---

## 检查代码时发现、用户本轮漏掉的重要问题

1. **按占位符输入 `~/...` 建群必失败，且群设置改工作目录完全不校验**
   - `apps/gui/src/app/NewGroup.tsx:76` 的占位符写着 `~/projects/…`，但 `crates/quattro/src/app.rs:93` 直接调 `std::fs::canonicalize(cwd)`，不会展开 `~`，真实用户照着示例输入会直接报错。
   - `crates/quattro/src/app.rs:114-124` 的 `update_group` 修改 `cwd` 时既不展开 `~` 也不校验目录是否存在，手误改错路径会直接保存，导致后续所有成员轮次启动失败（建议随 R10 一并修）。

2. **系统消息与后端错误全部是英文，和中文界面割裂**
   - `crates/quattro/src/app.rs:247, 260`（招募/移出成员）和 `crates/quattro/src/scheduler.rs:103, 222`（达到协作上限暂停、轮次失败）写死了英文系统消息；实际上 `MessageRow.tsx:111-120` 的图标正则已经预留了中文关键词。建议统一改成简洁中文。

3. **群达到协作上限自动暂停（`group.paused`）时，界面没有任何持续状态提示**
   - `crates/quattro/src/scheduler.rs:97-107` 会把 `group.paused` 置为 `true` 并推送 `Event::Group`，`api.ts:19` 也定义了 `paused: boolean`，但整个 `apps/gui/src` 没有任何组件读取它。真触发上限后，除了一条易被滚走的英文系统消息外，用户看不出团队已被暂停、也看不出"发一条消息即可恢复"。

4. **消息附件既不能预览图片，也不能点击打开**
   - `apps/gui/src/features/chat/Files.tsx` 注释写着 "image previews and file chips"，但实际实现只是不可点击的静态 `<span className="att">`，连图片缩略图和点击用系统打开都没有。一旦用户开始传截图或日志附件，会立刻撞到这个断层。

5. **`NewGroup` 弹窗在 `App.tsx` 和 `Rail.tsx` 重复挂载了两套独立状态**
   - `apps/gui/src/app/App.tsx:135`（空状态按钮）与 `apps/gui/src/app/Rail.tsx:98`（侧栏 `+` 与命令面板）各自维护了一份 `creating` 状态。实现 R13 的 `⌘/Ctrl+N` 时应合并为一处（放在 `App.tsx` 或 store），避免潜在的双重弹窗。
