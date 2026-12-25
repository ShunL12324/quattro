# Quattro page rules

**Two levels at most.** Start with a flat pane. Add one surface for a decision, form or detail. Inside it, separate rows with space and hover tone. Keep keyboard focus visible with `--focus-ring`.

## Choose a [role](css/tokens.css)

| Part | Use in either theme |
| --- | --- |
| Layout | `--surface-window` for projects, `--surface-side` for threads and team, `--surface-column` for chat |
| Task or member | `--surface-side`, with `--depth-over` where it lies over chat. Sections lie flat on the page's one edge; a row's hover tone reaches past it |
| Settings or dialog | Headings and gaps between sections. One `--surface-dialog` with `--depth-dialog` around a dialog |
| Card or decision | `--surface-card` with `--r-card`, or `--surface-decision` with `--decision-radius` and `--surface-answer` choices |
| Navigation | `--surface-hover` and `--surface-press` for feedback, `--surface-active-row` with `--depth-active-row` for selection |
| Controls | `--surface-field` for input, `--surface-control` for buttons, `--surface-key` for the primary action |

Align headings and fields. Space related items by `--u2` (4 px), neighbours by `--u4` (8), groups by `--u6` (16). Icons use `--icon-row` (16) or `--icon-inline` (14).

Default type is `--meta` (12 px), `--label` (13), `--body` (14), `--title` (16). Use 400 for rows, 500 for selection, 600 for pane titles and decision questions. Keep jobs beside names. Show one state and at most one portrait per row. Amber asks for a decision.

## Glass, if selected

Only [floating controls](css/floating.css) sample the backdrop. Match `--filter-head`, `--filter-composer`, `--filter-menu`, `--filter-pill` and `--filter-tab` to the chat header, message box, menu, jump button and selected tab. Never stack glass. Keep panes and cards solid.

Check floating text at **4.5:1** over black and white. Windows may bend the rim. Mac uses blur, tint and rim. Fall back to solid for unsupported blur, reduced transparency, increased contrast or forced colours.

## Seven movements

Return to the source. Allow interruption. Press changes tone without shrinking. Reduced motion shows the end state immediately.

| Moment | Motion | Timing |
| --- | --- | --- |
| Tab | Slide and resize the selection under stationary labels | `--step` (200 ms) · `--ease` |
| Menu | Travel `--u2` from the trigger and back | In `--fade` (140 ms) · `--ease`, out `--touch` (80 ms) · `--exit` |
| Task | Slide `--u5` from the right, reverse on Back | In `--shift` (240 ms) · `--ease`, out `--fade` · `--exit` |
| Chat | Lift sent text `--u5`, new replies `--u2`. Keep earlier text still | `--step` · `--ease` |
| Work | Reveal only the action. Pulse one dot beside the reserved time slot | `--step` · `--ease`, then `--work-pulse` (2.4 s) · ease-in-out |
| Thread | Move selection `--u2` from the left. Keep the header still | `--fade` · `--ease` |
| Jump | Raise the button `--u3` above the composer, lower it at the end | `--fade` · `--ease` |
