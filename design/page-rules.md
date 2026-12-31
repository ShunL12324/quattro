# Quattro page rules

**Two levels at most.** Start with a flat pane. Add one surface for a decision, form or detail. Inside it, separate rows with space and hover tone. Keep keyboard focus visible with `--focus-ring`.

## Eight rules

1. **Three layers in a view.** What waits for the boss or runs now, then what the view is about, then the rest, dim or behind one line.
2. **A fact once.** A number, a name or a state stands in one place of a view.
3. **Resting and finished are one line** at the end of their list (`.quiet-line`). A few open in place. Finished tasks and threads open in a window with a search.
4. **The same thing looks the same everywhere:** one row for a task, a member, a thread, a change.
5. **A click on a row opens its page** in place of the chat, and Back returns. **A member is the exception:** a click on one, wherever it is, opens the same window over the view, never a page. Other dialogs are only for filling in, for confirming and for the finished window.
6. **One visible button per place.** The rest is in "…", and a right click shows the same menu.
7. **One word and one colour for a state:** Waiting for you (amber), Failed (red), running (blue). A task somebody reported stuck is Blocked (red).
8. **A control stays only if the boss asked for it** or work stops without it.

### Measures

| What                | Measure                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| Row                 | One line `--panel-row` (32 px), two lines `--row-l` (48)                       |
| Left edge           | One for each column. Words after an icon stand on one second line              |
| Right edge          | Faces, times, arrows and actions end on it: the drawing, not its box           |
| Action of a row     | A word at the right edge (`.row-word`), its plate only under the pointer       |
| Button with a plate | Forms, dialogs, decision and failure cards                                     |
| Text                | One size for list titles, one for remarks beside them. Icons `--icon-row` (16) |
| Form                | One edge: the label over its field                                             |
| Between views       | Space. The line shows only while it is dragged or under the pointer            |

## Choose a [role](css/tokens.css)

| Part                       | Use in either theme                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout                     | `--surface-window` for projects, `--surface-side` for threads and team, `--surface-column` for chat                                         |
| Detail in chat             | `--surface-column` with the chat’s `--measure` for the heading and body. Files, diffs and wide documents can use the full width                  |
| Member, settings or dialog | Headings and gaps between sections. One `--surface-dialog` with `--depth-dialog` around a dialog                                            |
| Card or decision           | `--surface-card` with `--r-card`, or `--surface-decision` with `--decision-radius` and `--surface-answer` choices                           |
| Navigation                 | `--surface-hover` and `--surface-press` for feedback, `--surface-active-row` with `--depth-active-row` for selection                        |
| Controls                   | `--surface-field` for input, `--surface-control` for buttons, `--surface-key` for the primary action                                        |

Align headings and fields. Space related items by `--u2` (4 px), neighbours by `--u4` (8), groups by `--u6` (16). Icons use `--icon-row` (16) or `--icon-inline` (14).

Default type is `--meta` (12 px), `--label` (13), `--body` (14), `--title` (16). Use 400 for rows, 500 for selection, 600 for pane titles and decision questions. Keep jobs beside names. Show one state and at most one portrait per row. Amber asks for a decision. Use `--on-signal` for the number on `--dot-signal` in both themes.

## Lists and decisions

- Align [loading, empty and failed states](../apps/gui/src/ui/PaneState.tsx) with the first row. Delay the loading text by 300 ms. Keep an error selectable and put retry below it when available.
- Size the [finished list](../apps/gui/src/ui/Finished.tsx) to its contents, up to `min(56vh, 560px)`. Hold that height while filtering and centre the no-match message in the list.
- Keep project creation in reach when the rail folds. When the thread column folds into a menu, keep the project name and thread creation there too.
- Leave `--u5` between thread sections and `--u1` from a heading to its rows. Mark an open finished thread with a check. When renaming, keep the preview and any error outside the field.
- Focus the thread menu itself on opening, the first item in a decision list, and the search field in Finished. Up, Down, Home and End navigate thread and decision rows. Escape returns focus to the menu trigger.
- Keep three or fewer project tabs together at the left. With four or more, fill the available width.
- Show what holds up a task above its description. Link each unfinished prerequisite by its title and number. The owner opens the member dialog.
- In search results, keep the type searchable and in the accessible name. Only show a badge for destinations, task stages and the lead. Keep Esc in the footer.
- Put short context under a decision question. Only longer or multiline prose can fold. Keep pictures, links, lists and tables visible. On answer, keep the question beside the answer and let each truncate separately. Expand to read both in full.
- In a decision reply, Enter starts a line. The confirmation button or Ctrl/⌘ + Enter submits it. In the Inbox, let the reader choose before focusing a reply field.

## Related screens

1. [Schedules](../apps/gui/src/features/schedules/SchedulesView.tsx). Give a failed Last run up to two lines for “Failed · Sign-in for Antigravity has expired”. Keep the full cause and time available on hover and focus. Below 760 px of **pane** width put timing under the name, thread and cadence. When the column headings disappear, prefix the two values with “Next” and “Last run” (下次、上次运行). Keep stopped, paused, skipped and offline states distinct. The row opens its thread. Stop has its own target at the right edge.
2. [Member header](../apps/gui/src/features/members/MemberWindow.tsx). Keep name, job and the available action at the top. Give a pending question or current failure a wrapping line of its own below the state. Show the question first, with the source thread separate when elsewhere. For a member currently in error, only use the latest loaded turn when it matches that member, thread, engine and failure. If uncertain show just the state. Keep Answer, Retry and the full turn history under their existing conditions.
3. [Member at work](../apps/gui/src/features/members/MemberWindow.tsx). Put the current action and Stop before the usage figures. In the live run, show the newest reported step once, then earlier steps and changed files, then token counts and context usage. Keep links to the work and the log. Leave historical turns in their existing order.
4. [What holds up a task](../apps/gui/src/features/tasks/TaskReader.tsx). Lead with the question, block, return instruction or failure cause and its available action (Answer, Open in chat or Open log). Put the sender with job below if different from the owner above. Use a time today and a local date such as “Jan 1” or “1月1日” earlier, with the full timestamp on hover and focus. A bare “1/1” here looks like progress. Keep prerequisite links and the existing fallback when the reason is missing.
5. [New task and subtask](../apps/gui/src/features/tasks/NewTaskDialog.tsx). Order the fields and tab stops Title, Assign to, Parent task, Waits for, Description. Keep both relationship fields together when present. Start the optional description at three rows (the short window’s 88 px also at full height) and allow vertical resizing. Keep parent defaults, drafts, validation, Cancel, Add task and submission shortcuts.
6. [Search](../apps/gui/src/app/paletteItems.tsx). Rename only the Projects **filter** to “Go to” (前往), matching its results including threads, Settings, Schedules and commands. Use “Search Quattro” (搜索 Quattro) in the field. Suppress a redundant badge when the title already names the kind, e.g. “Settings · Settings” and “Current project · Project”. Keep the kind searchable and in the accessible name.
7. [Chat menu](../apps/gui/src/app/Threads.tsx). When the only item is Search in this chat, put the magnifier in the same slot and open search directly. Give it that accessible name and show Ctrl/⌘ + F in the tip. For multiple items keep … with search first, then Open working folder when available, then thread actions. Keep the title’s context menu and keyboard access to each action.
8. [Thread menu](../apps/gui/src/app/threadActions.tsx) and [message menu](../apps/gui/src/features/chat/MessageRowParts.tsx). Replace “Split off a copy” with “Start a thread from this chat” (从这段聊天新建 thread), and “Split off a thread here” with “Start a thread from this message” (从这条消息新建 thread). Keep the B shortcut, origin link and separate Move to a thread action.
9. [Engine controls](../apps/gui/src/features/engines/EngineControls.tsx). Label the button and menu entries “Edit launch command” and “Edit usage script” (编辑启动指令、编辑用量脚本). Use “Hide editor” (收起编辑器) on the expanded button, with `aria-expanded` and the editor name in its accessible label. Keep the error with the engine, plus Check again and the existing save actions.
10. [Remote control](../apps/gui/src/app/Remote.tsx). Call the two directions “Share this computer’s projects” and “Use projects on other computers” (共享本机的项目、使用其他电脑上的项目). Under the host switch put pending requests with their device details and Allow / Deny first, then the join code and paired devices. Keep the outbound connections and join form under the second heading. Retain help, expiry, errors and removal confirmations.

## Glass

1. Limit [glass](css/floating.css) to the chat header, composer, one menu, jump button and selected tab. Use the matching filter roles (`--filter-head`, `--filter-composer`, `--filter-menu`, `--filter-pill`, `--filter-tab`). Pick a fixed blur for legibility, currently 8 px.
2. On Windows, stretch one small [displacement map per control type](../apps/gui/src/design/surfaces.ts) to keep the rim even. Mac uses blur, tint and rim.
3. Build each map once. Reuse it while the control moves or grows.
4. Keep the glass steady during fast scrolling. Use solid surfaces for unsupported blur, reduced transparency, higher contrast and forced colours.
5. Keep messages, large panes, cards and lists over dialogs solid. Avoid stacked glass and animated blur. Check text at **4.5:1** over both black and white.

## Movements

Return to the source. Allow interruption. Press changes tone without shrinking. Reduced motion shows the end state immediately. Use the names below for new work. One turn of a waiting mark uses `--spin` (900 ms).

Keep one entrance per menu. A list that stays mounted can leave by CSS. When a list disappears with its contents, call [leaveMenu](../apps/gui/src/ui/leaveMenu.ts) before removal.

| Moment | Motion                                                              | Timing                                                            |
| ------ | ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Tab    | Cover the full button, slide and resize under stationary labels     | `--step` (200 ms) · `--ease`                                      |
| Menu   | Every list: `--u2` from the trigger and back                      | In `--fade` (140 ms) · `--ease`, out `--touch` (80 ms) · `--exit` |
| Detail | Fade over chat in place. On Back, fade the detail out              | In `--fade` · `--ease`, out `--touch` · `--exit`                  |
| Project | Slide the selection by one row in project order. Bring in the heading from that direction | Selection `--fade`, heading `--step` · `--ease` |
| Answer | Settle to one line as the question and answer appear               | Height `--shift` · `--flow`, text `--step` · `--ease`           |
| Chat   | Lift sent text `--u5`, new replies `--u2`. Keep earlier text still  | `--step` · `--ease`                                               |
| Work   | Reveal only the action. Pulse one dot beside the reserved time slot | `--step` · `--ease`, then a 2.4 s ease-in-out pulse               |
| Thread | Move selection `--u2` from the left. Keep the header still          | `--fade` · `--ease`                                               |
| Jump   | Raise the button `--u3` above the composer, lower it at the end     | `--fade` · `--ease`                                               |
| Dialog | Page darkens, plate at once, its content rises `--u2`               | In `--fade` · `--ease`, out `--touch` · `--exit`                  |
| Fold   | Reverse from the current height on interruption. Turn the arrow      | `--shift` · `--flow`, arrow `--step` · `--ease`                   |
| Tip    | Fade in its place                                                   | In `--fade` · `--ease`, out `--touch` · `--exit`                  |
