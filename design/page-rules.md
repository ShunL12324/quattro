# Quattro page rules

**Two levels at most.** Start with a flat pane. Add one surface for a decision, form or detail. Inside it, separate rows with space and hover tone. Keep keyboard focus visible with `--focus-ring`.

## Eight rules

1. **Three layers in a view.** What waits for the boss or runs now, then what the view is about, then the rest, dim or behind one line.
2. **A fact once.** A number, a name or a state stands in one place of a view.
3. **Resting and finished are one line** at the end of their list (`.quiet-line`). A few open in place. Finished tasks and threads open in a window with a search.
4. **The same thing looks the same everywhere:** one row for a task, a member, a thread, a change.
5. **A click on a row opens its page** in place of the chat, and Back returns. **Two exceptions.** A task unfolds in its own row, one at a time, and the chat stays; a second click or Escape folds it. A member, wherever you click one, opens the same window over the view, never a page. Other dialogs are only for filling in, for confirming and for finished threads.
6. **One visible button per place.** The rest is in "…", and a right click shows the same menu.
7. **One word and one colour for a state:** Waiting for you (amber), Failed (red), running (blue). A task somebody reported stuck is Blocked (red).
8. **A control stays only if the boss asked for it** or work stops without it.

### Measures

| What                | Measure                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| Row                 | One line `--hit` (32 px), two lines `--row-l` (48)                             |
| Left edge           | One for each column. Words after an icon stand on one second line              |
| Right edge          | Faces, times, arrows and actions end on it: the drawing, not its box           |
| Action of a row     | A word at the right edge (`.chat-link`), its plate only under the pointer      |
| Button with a plate | Forms, dialogs, decision and failure cards                                     |
| Text                | One size for list titles, one for remarks beside them.                         |
| Form                | One edge: the label over its field                                             |
| Between views       | Space. The line shows only while it is dragged or under the pointer            |

### Alignment inside a row

- Compare the visible strokes of the icon with the first line of text. Centre the icon on that line when the text wraps. Keep the name, time and row actions on the same centre line. In a member window check the name against Answer, Retry and Close.
- Give every button or disclosure with a background its full inner padding, including on hover and when open. In Member settings the gear starts where text starts in the fields below. Leave matching space at the right for the arrow.
- Under a list, align the words of a plain action with the list text and let the hover background extend outwards. Check Show more, Add variable and Older runs in both states. Keep the click area intact.
- In a confirmation, name what will change and put the consequence in the text. Keep one heading and one pair of actions. Avoid a second warning icon.

## Choose a [role](css/tokens.css)

| Part                       | Use in either theme                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Layout                     | `--surface-window` for projects, `--surface-side` for threads and team, `--surface-column` for chat                             |
| Detail in chat             | `--surface-column` with the chat’s `--measure` for the heading and body. Files, diffs and wide documents can use the full width |
| Member, settings or dialog | Headings and gaps between sections. One `--surface-dialog` with `--depth-dialog` around a dialog                                |
| Card or decision           | `--surface-card` with `--r-card`, or `--surface-decision` with `--r-modal` and `--surface-answer` choices                       |
| Navigation                 | `--surface-hover` and `--surface-press` for feedback, `--surface-active-row` with `--depth-active-row` for selection            |
| Controls                   | `--surface-field` for input, `--surface-control` for buttons, `--surface-key` for the primary action                            |

Align headings and fields. Space related items by `--u2` (4 px), neighbours by `--u4` (8), groups by `--u6` (16).

An icon has one of four sizes, chosen by what it does there, never a number: `Icon` takes the name (`size="control"`). The type check and a test refuse anything else, in the app and in the handbook.

| Size                  | For                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `inline` (14)         | A mark among words, an arrow at the end of a row, a small button with a word             |
| `row` (16)            | The icon a row begins with, a small button (`mini`) without words. The default           |
| `control` (18)        | A button without words, navigation, the field that leads a window                        |
| `large` (24)          | An empty view, a notice that stands alone                                                |

Default type is `--meta` (12 px), `--label` (13), `--body` (14), `--title` (16). Use 400 for rows, 500 for selection, 600 for pane titles and decision questions. Keep jobs beside names. Show one state and at most one portrait per row. Amber asks for a decision. Use `--on-signal` for the number on `--dot-signal` in both themes.

## Right panel

### One row of tabs

- Start with Tasks at full height. In order, show Tasks, Members, Changes, Files, Knowledge and … (任务、成员、改动、文件、知识、…). Fit the words at their actual size, with padding. Move the rightmost that do not fit into … and keep the selected destination visible, including one opened by a link or the search palette. Reserve space for window controls above the tabs on Windows. Check English and Chinese at 252 and 360 px and in the 340 px overlay.
- In … put overflowed destinations in order, then Commits, Project settings and **Show together**. With a single view open, **Show together** (同时显示) offers the other views by name. When several are open, show the check marks so each can be removed. Use the actual last project tab (Changes, Files, Knowledge, Commits or Project settings) in place of “Project”. With Tasks open and Files remembered, offer Members and Files. Stack the chosen views vertically with adjustable dividers. A regular tab click returns to one full view. Switch everyone from the old initial combination to the single view once. Preserve subsequent choices.
- Keep panel visibility, resizing, keyboard access and existing links. A hidden map does no reading or drawing. Preserve the reader’s position when returning to a list.
- In a threaded project, the right panel stands beside the chat down to 1041 px with the project rail folded. At 1100 px, a 60 px rail, 272 px thread list and 330 px panel leave 438 px for chat. Check Retry, Confirm answer, the composer and the Windows controls together. At 1040 px and below it folds away and opens as a 340 px overlay under the chat header.

### Tasks in a thread

Start with List. Remember List / Map (列表 / 地图) separately for Main thread and for other threads. Put the switch, one quiet New task action (even when empty) and progress in the Tasks head. For progress show “5 of 14 done” with a thin bar. Both views use the same non-dropped tasks with no children. Never add parents, dropped tasks or questions without a task to that total. Omit the fraction when there is no work to count.

1. Begin List with the outcome, up to two lines above progress. Keep the full goal reachable. Skip a missing goal and one that merely repeats the thread title. For a closed thread put its result here and first in the line at the foot of chat. An empty closed thread says it is closed.
2. **Waiting for you** shows each actual question, including one without a task. Answer opens that question.
3. **Blocked** shows the reported obstacle. **Failed** shows the cause of a failed run on this task, even if nobody marked it blocked. Agree across the list, its unfolded row, the map and search. The list has no Retry and no Answer: its row leads to the failure or the question in the chat, where they are. If a member has two tasks, only the one whose run failed shows it.
4. **New result** shows each task handed in since the boss last read the thread: its title, then the member and the result in up to two lines. The latest comes first and there is no count. It stays until they leave the thread and is then under Finished.
5. **In progress** is open, with a face and title, then the member, job and current step. Show subtasks under their parent.
6. **To do** stays open. Keep the space for a face. For an unassigned task, show the empty-person icon and “Nobody yet” (还没有人). A prerequisite takes priority on the second line. Name the task each row waits for. Shorten long names in place and show the full title on hover or focus. Show five, then “N more” to expand in place.
7. **Finished N** and **Dropped N** are separate quiet lines. Finished opens its searchable window. Leave a way to read dropped tasks.

A row opens the task over chat. Back returns. A face opens the same member dialog everywhere. Show each task once in its most urgent applicable place.

Map gets the available height. Fit whole columns to the width where possible. When fitting the entire tree would make words hard to read, start on the current work with the question or task fully visible and keep Whole plan within reach. Keep the figures and the goal at the bottom of the tree, with no repeated outcome above it. Keep zoom, pan, Whole plan, previews, Answer, Open task and member access. Move the jumps to the first question (even without a task), first blocked task and first running task into the map’s … menu. Omit the old coloured totals, repeated title and All threads row.

### Tasks in Main thread

- Open on Map. Put the open-thread count here only. Fit one column to the width and scroll vertically. Each entry has its title, one state, done / total and the small tree. Give a failure the member’s name and the cause. For a wait, show what the thread is waiting for. Keep threads without tasks and group resting threads behind one line. The title opens the thread. Use the same lower-corner zoom and reset controls as in a thread. Pan when enlarged.
- List starts with questions for the boss, blocks and failures across the project, then new results with the member and thread below, then Main’s own work, then the other threads’ tasks grouped by thread. Distinguish thread headings from states. Use the same task rows and order. Any count in List counts tasks. Keep finished work from closed threads reachable. Omit the goal line. When Main has neither tasks nor threads, keep New task and omit the empty bar and view switch.

### People and project tools

- Members in an open thread starts with **In this thread**. Show people working with their current step, then people waiting, then one “N resting” line. Keep people busy elsewhere under **Elsewhere in the project**, initially folded. Main shows the whole project. Keep Invite in the head, member actions, usage and the same member window.
- In Members, Answer uses the same primary mini button and Retry the same quiet mini button. Count people at work consistently across the thread list and Members. Name the scope if it differs. Explain amber times on hover and focus. They measure the duration of the current step or wait. Use [the shared thresholds](../apps/gui/src/lib/span.ts).
- Changes starts with **This thread** when any of its working folders have uncommitted files or unmerged commits. Fold **Rest of the project**, including unassigned roots. With no changes of its own, or in Main, show the whole project immediately. End with a **Commits** line to the same view as the menu and existing links.
- Files, Knowledge and Project settings keep their project scope and get the full available height. Folders and branches expand in place. File content, diffs and documents open over chat with Back.

## Lists and conversations

- Align [loading, empty and failed states](../apps/gui/src/ui/PaneState.tsx) with the first row. Delay the loading text by 300 ms. Keep an error selectable and put retry below it when available.
- Size the [finished list](../apps/gui/src/ui/Finished.tsx) to its contents, up to `min(56vh, 560px)`. Hold that height while filtering and centre the no-match message in the list.
- Keep project creation in reach when the rail folds. Give the Search, Decisions and Schedules icons both an accessible name and a tip. When the thread column folds into a menu, keep the project name and thread creation there too.
- In the [thread column](page.html?p=threadChat&locale=en&theme=paper) keep the project and New thread, pinned Main thread, Need you, Open and Closed. Leave `--u5` between sections and `--u1` from a heading to its rows. At 272 px, use 6 px outer insets and 8 px row padding for one 244 px text edge. Mark an open finished thread with a check. When renaming, keep the preview and any error outside the field.
- Use [`.thread-entry`](css/conversation.css) for two-line rows. Put the title, one state mark with a name and the time on line one. Keep distinct marks for questions, mentions, failures, blocks and running work. Give the whole second line to the question, cause or preview. Keep drafts, unread cues, multiple-question counts, state and time tips, ordering and row actions.
- Show one title in the chat head. The pinned [Main thread](page.html?p=threadMain&locale=en) row returns to Main. At 840 px and below, the title opens the same thread list with Main at its top. Keep the panel toggle, search, thread actions, project folder commands and Back from a detail.
- Focus the thread menu itself on opening, the first item in a decision list, and the search field in Finished. Up, Down, Home and End navigate thread and decision rows. Escape returns focus to the menu trigger.
- Show what holds up a task, then its subtasks, above the description. Link each unfinished prerequisite by name. Show the full title on hover and focus. Keep the number alongside the title in the unfolded row. Use a number alone only when the title is unavailable. The owner opens the member dialog.
- In search results, keep the type searchable and in the accessible name. Only show a badge for destinations, task stages and the lead. Keep Esc in the footer.

### Notices

Match the space to the action. Show a fact once, even when the project rail is folded.

| What the reader can do   | Form                                                                                                     | Examples                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Read, or inspect details | One quiet line on the message text edge. Use the same type size and height as a folded member update.    | Offline with the last contact time, an automatic retry, a past failure, a reported block. |
| Take one action          | Two lines and the action, about 60 px high. Keep a necessary instruction visible even if it adds a line. | A current failure with Retry, an update with Switch now and whose work it interrupts.     |
| Make a choice            | A decision card with the question, context, options, reply and one confirmation.                         | A request in chat, Decisions or a task.                                                   |

Keep Go on in the paused project’s row. A message sent there can have one quiet reminder underneath. Keep Go on and Switch now reachable when space is tight. On a failed start show the warning once, the title first, then quieter error text and full details on demand.

### Failures and decisions

- For a current, retryable [failure](css/conversation.css), show the cause and time on the first line, the member and linked task on the second. Centre Retry and … beside them. Use weight 500 for the cause and 400 for any instruction. Keep instructions needed to act visible. A long cause can shorten with a tip and expand in place.
- After Retry, show “Trying again” (再次尝试中) while queued. For a retry in progress, a later turn or a recovered failure, use the quiet line with a small icon, name, short reason, state and time. Reserve red for an outstanding failure. Click or Enter expands the selectable reason, instruction, duration, job and log in place.
- Render inline code without its backticks here and in the thread preview. Preserve the original error for copying. A numbered task opens its page. A thread name alone is plain text. Keep Open log, Give to someone else and Copy error under their existing conditions. The … menu, right click and Shift + F10 offer the same actions.
- Put short context under the decision question. Only longer or multiline prose can fold. Keep pictures, links, lists and tables visible. Use [`.decision-stack`](css/decision.css) in chat and in Decisions. Give choices one column with radio marks and letter labels. Place “Recommended” (推荐) directly after the suggested option’s words in a stronger grey than the reply placeholder. Let it wrap under those words when space runs out. Leave a new request unselected.
- Selecting an option replaces custom text. Typing replaces the selection. Arrow keys move between choices. Keep the full-width reply field above one **Confirm answer** (确认答复) button for either answer, disabled until a choice or nonblank text. Enter starts a line. Ctrl/⌘ + Enter submits a written reply. Preserve drafts, input method composition, send errors and busy states. On answer, keep question and answer side by side and truncate each separately. Expand to read both in full. Clear the answered question’s waiting state in the list, map and Members without waiting for the next turn.
- In [Decisions](page.html?p=threadDecisions&locale=en&theme=paper) each `.inbox-source` is one link, “Project / Thread →”, with the project icon and the computer name where applicable. Omit an absent segment and its separator. Open the exact message in chat, retaining the draft. Put sender, job and time at the other edge or on a second line at 440 px or less. Omit the repeated Waiting for you in this dialog. Open with focus on the dialog, leaving the reader to choose a question.

## Related screens

1. [Schedules](../apps/gui/src/features/schedules/SchedulesView.tsx). Give a failed Last run up to two lines for “Failed · Sign-in for Antigravity has expired”. Keep the full cause and time available on hover and focus. Emphasize the next run and put the cadence below it. Below 760 px of **pane** width put timing under the name and thread, with the cadence beside the next run. When the column headings disappear, prefix the two values with “Next” and “Last run” (下次、上次运行). Keep stopped, paused, skipped and offline states distinct. The row opens its thread. Use a quiet “End schedule” (结束日程) button at the right edge. Ask for confirmation, naming the schedule and explaining that its text and times will be deleted. Cancel keeps it intact.
2. [Member header](../apps/gui/src/features/members/MemberWindow.tsx). Size the dialog to its content up to the existing maximum height. Keep name, job and the available action at the top. Show the engine, model and effort with the identity before the run history. Give a pending question or current failure a wrapping line of its own below the state. Show the question first, with the source thread separate when elsewhere. For a member currently in error, only use the latest loaded turn when it matches that member, thread, engine and failure. If uncertain show just the state. Show a current failure once. Keep Answer, Retry and the full turn history under their existing conditions.
3. [Member at work](../apps/gui/src/features/members/MemberWindow.tsx). Give Stop turn the same quiet button as Retry. In the live run, show the current step once and the task directly below it. Order earlier steps newest first, then show changed files. Fold the four token counts and context bar under the total, e.g. “494.2k tokens”. Keep links to the work and the log. Leave historical turns in their existing order.
4. [Unfolded task](../apps/gui/src/features/tasks/TaskReader.tsx). For running work, use the same state word as the map and one live line from the same step. Otherwise lead with what holds it up. Lead to an open question or a current failure in the chat, with no Answer or Retry here. Give a reported block a quiet reason and the same link. Keep return instructions and log access. Put the sender with job below if different from the owner above. Use a time today and a local date such as “Jan 1” or “1月1日” earlier, with the full timestamp on hover and focus. A bare “1/1” here looks like progress. Keep prerequisite links and the existing fallback when the reason is missing.
5. [New task and subtask](../apps/gui/src/features/tasks/NewTaskDialog.tsx). Order the fields and tab stops Title, Assign to, Parent task, Waits for, Description. Keep both relationship fields together when present. Start the optional description at three rows (the short window’s 88 px also at full height) and allow vertical resizing. Keep parent defaults, drafts, validation, Cancel, Add task and submission shortcuts.
6. [Search](../apps/gui/src/app/paletteItems.tsx). Rename only the Projects **filter** to “Go to” (前往), matching its results including threads, Settings, Schedules and commands. Use “Search Quattro” (搜索 Quattro) in the field. Suppress a redundant badge when the title already names the kind, e.g. “Settings · Settings” and “Current project · Project”. Keep the kind searchable and in the accessible name. Use the same member names and task states as in the rest of the app, including Blocked in red.
7. [Chat menu](../apps/gui/src/app/Threads.tsx). When the only item is Search in this chat, put the magnifier in the same slot and open search directly. Give it that accessible name and show Ctrl/⌘ + F in the tip. For multiple items keep … with search first, then Open working folder when available, then thread actions. Keep the title’s context menu and keyboard access to each action.
8. [Thread menu](../apps/gui/src/app/threadActions.tsx) and [message menu](../apps/gui/src/features/chat/MessageRowParts.tsx). Replace “Split off a copy” with “Start a thread from this chat” (从这段聊天新建 thread), and “Split off a thread here” with “Start a thread from this message” (从这条消息新建 thread). Keep the B shortcut for starting a thread and the separate Move to a thread action. When the source is accessible, put “Go to original message” (跳到原消息) before the fork action and jump to that exact message. For a whole chat, use “Go to original chat” (返回原对话) and open the source thread.
9. [Engine controls](../apps/gui/src/features/engines/EngineControls.tsx). Label the button and menu entries “Edit launch command” and “Edit usage script” (编辑启动指令、编辑用量脚本). Use “Hide editor” (收起编辑器) on the expanded button, with `aria-expanded` and the editor name in its accessible label. Keep the error with the engine, plus Check again and the existing save actions.
10. [Remote control](../apps/gui/src/app/Remote.tsx). Call the two directions “Share this computer’s projects” and “Use projects on other computers” (共享本机的项目、使用其他电脑上的项目). Under the host switch put pending requests with their device details and Allow / Deny first, then the join code and paired devices. Keep the outbound connections and join form under the second heading. Retain help, expiry, errors and removal confirmations.

## Glass

1. Limit [glass](css/floating.css) to the chat header, composer, one menu, jump button and selected tab. Use the matching filter roles (`--filter-head`, `--filter-composer`, `--filter-menu`, `--filter-pill`, `--filter-tab`). Pick a fixed blur for legibility, currently 8 px.
2. On Windows, stretch one small [displacement map per control type](../apps/gui/src/design/surfaces.ts) to keep the rim even. Mac uses blur, tint and rim.
3. Build each map once. Reuse it while the control moves or grows.
4. Keep the glass steady during fast scrolling. Use solid surfaces for unsupported blur, reduced transparency, higher contrast and forced colours.
5. Keep messages, large panes, cards and lists over dialogs solid. Avoid stacked glass and animated blur. Check entered text, labels, instructions and actions at **4.5:1** over both black and white.
6. The only exception is a hint in an empty field with its own accessible name. Use `--placeholder` once at full opacity, independent of floating text colours. On the composer keep the backing at 91% graphite and 89% paper. The hint can approach **3:1** over the brightest or darkest content. Never put required information in that hint.

## Movements

Return to the source. Allow interruption. Press changes tone without shrinking. Reduced motion shows the end state immediately. Use the names below for new work. One turn of a waiting mark uses `--spin` (900 ms).

Keep one entrance per menu. A list that stays mounted can leave by CSS. When a list disappears with its contents, call [leaveMenu](../apps/gui/src/ui/leaveMenu.ts) before removal.

| Moment  | Motion                                                                                    | Timing                                                            |
| ------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Tab     | Cover the full button, slide and resize under stationary labels                           | `--step` (200 ms) · `--ease`                                      |
| Menu    | Every list: `--u2` from the trigger and back                                              | In `--fade` (140 ms) · `--ease`, out `--touch` (80 ms) · `--exit` |
| Detail  | Fade over chat in place. On Back, fade the detail out                                     | In `--fade` · `--ease`, out `--touch` · `--exit`                  |
| Project | Slide the selection by one row in project order. Bring in the heading from that direction | Selection `--fade`, heading `--step` · `--ease`                   |
| Answer  | Settle to one line as the question and answer appear                                      | Height `--shift` · `--flow`, text `--step` · `--ease`             |
| Chat    | Lift sent text `--u5`, new replies `--u2`. Keep earlier text still                        | `--step` · `--ease`                                               |
| Work    | Reveal only the action. Pulse one dot beside the reserved time slot                       | `--step` · `--ease`, then a 2.4 s ease-in-out pulse               |
| Thread  | Move selection `--u2` from the left. Keep the header still                                | `--fade` · `--ease`                                               |
| Jump    | Raise the button `--u3` above the composer, lower it at the end                           | `--fade` · `--ease`                                               |
| Dialog  | Page darkens, plate at once, its content rises `--u2`                                     | In `--fade` · `--ease`, out `--touch` · `--exit`                  |
| Fold    | Reverse from the current height on interruption. Turn the arrow                           | `--shift` · `--flow`, arrow `--step` · `--ease`                   |
| Tip     | Fade in its place                                                                         | In `--fade` · `--ease`, out `--touch` · `--exit`                  |
