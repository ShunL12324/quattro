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
- Show a task's subtasks above its description: how far it is comes before the details.
- Show what holds up a task above its description. Link each unfinished prerequisite by its title and number. The owner opens the member dialog.
- In search results, keep the type searchable and in the accessible name. Only show a badge for destinations, task stages and the lead. Keep Esc in the footer.
- Put short context under a decision question. Only longer or multiline prose can fold. Keep pictures, links, lists and tables visible. On answer, keep the question beside the answer and let each truncate separately. Expand to read both in full.
- In a decision reply, Enter starts a line. The confirmation button or Ctrl/⌘ + Enter submits it. In the Inbox, let the reader choose before focusing a reply field.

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
