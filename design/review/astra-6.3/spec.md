# Task: three complete UI upgrade plans for the Quattro desktop app

You are reviewing the visual and interaction design of Quattro, a desktop app (Tauri + React) where one human ("the boss") works with a team of AI agents in group chats. Each group has: a chat, a composer, members (AI agents with hand-drawn avatars), a task board, decisions waiting on the boss, changes (git), files, and group settings. There is also an app settings dialog (incl. remote control between computers), a search palette and first-launch states.

Your job: write THREE complete, clearly distinct upgrade plans for the whole UI. This is design work only: do NOT change any app code (nothing under `apps/`, `crates/`). Write only inside `design/review/astra-6.3/`.

## What to look at first

1. Screenshots of the current app: `design/review/astra-6.3/screens/` (read `index.md` there; every screen exists in `-dark` and `-paper` (light) theme, 1440x900 @2x). Open and look at every one of them before judging anything.
2. The code, to ground your proposals in what exists:
   - tokens and global styles: `apps/gui/src/styles/` (start with `tokens.css`, `controls.css`, `overlays.css`, `identity.css`)
   - shell: `apps/gui/src/app/` (Rail = group list, GroupHeader, Settings, Palette, NewGroup, Remote)
   - chat + composer: `apps/gui/src/features/chat/` (MessageRow, Composer, Markdown, chat.css, composer.css)
   - side panel, members, decisions: `apps/gui/src/features/panel/`, `apps/gui/src/features/members/`
   - task board and card: `apps/gui/src/features/tasks/` (TaskCard, TasksTab, StageArt)
   - icons / avatars / motion: `apps/gui/src/design/` (lib/icons.js, lib/avatars.js, icon-motion.js), `motion` (framer motion) is a dependency
   - earlier design explorations: `design/explore/`

## The boss's taste: hard constraints (not up for debate)

- Simple, elegant, refined through motion and small details, not through decoration. "Correct but ordinary" is a fail: each plan needs a distinctive point of view.
- Flat: no bevels, no convex/glossy surfaces, no glows, no diffused-light dots.
- Soft and friendly, not sharp: large radii, nested radii concentric; icons with rounded caps and joins.
- Cool neutral greys (it is an engineering tool), NOT warm. Amber is reserved for "needs you" (the boss must act) and nothing else.
- Avatars are hand-drawn illustrations with artistic quality; never text monograms, never conventional box robots (visor + ears).
- No side accent bars (a coloured stripe on the edge of a card/row).
- Controls in one row have matching heights; icon + text centred; no mono engraved UPPERCASE labels, no tick/dimension rules.
- Quiet by default: normal states are not shown (e.g. no "connected" badge); only exceptions speak.
- Every icon animates when it is interactive, and its end frame must read correctly as the static icon.
- Engines (Claude Code, Codex, Antigravity) use their official brand marks.
- The interface language is Chinese first (zh-CN), English second: type choices must work for CJK + Latin mixed text.

## Each plan must cover (all four, fully)

1. **Design system**: tokens with concrete values for both themes (dark and light): colour (neutrals ramp, text levels, surfaces/elevation by tone, borders, semantic colours incl. the single amber), type scale (families for CJK + Latin + mono, sizes, line heights, weights), spacing scale, radii (and the concentric rule), elevation (flat: how layers separate without glow), iconography rules (grid, stroke, caps, sizes, motion rule), motion tokens (durations, easings, springs). State how each maps onto/replaces the current `tokens.css`.
2. **Component polish**, each with states (default, hover, focus, active, disabled, loading/working, error where relevant), sizes and spacing in px:
   - composer (empty / typing / multi-line / attachments / @mention picker / sending / disabled)
   - task card (todo / working / with subtasks / done / blocked / needs the boss)
   - member card / member row (idle / working with live step / busy / error / the member page)
   - message bubble (boss vs member, system line, code, card links, images, replies, read marks, hover actions)
   - group row in the sidebar (selected / unread / mentioned / needs you / remote group)
   - decision card (open ask waiting on the boss; answered)
3. **Information hierarchy**: for every main screen (chat, side panel, board, card detail, member page, changes, files, settings, palette, first launch): what is primary, secondary, and hidden until needed (hover/expand/detail). Call out today's concrete problems you see in the screenshots (e.g. what competes for attention, what is too loud or too buried, what gets pushed out of view) and how the plan fixes each.
4. **Interaction and motion design**: what moves, when, why; durations/easing per interaction (send a message, message arrives, member starts/stops working, card moves stage, panel/detail open and close, decision appears/answered, hover/press, menus/dialogs, theme switch, reduced motion). Include the choreography (what leads, what follows) for the 5 most important moments.

The three plans must differ in their core idea (e.g. what the product should feel like and how it gets there), not just in colour values. Name each plan, and open each with a one-paragraph thesis and the 3-5 design principles that drive it.

## Self-review: three rounds per plan

For EACH plan, do three rounds of critique → revise before it is final:
- Round n: critique the current draft hard: against the constraints above, against the screenshots (does it actually fix what is wrong there?), for feasibility in this codebase, for being ordinary, for consistency inside the plan. List concrete problems, then revise the plan.
- Keep the notes: `design/review/astra-6.3/rounds/plan-X-round-N.md` (X = A/B/C, N = 1..3): the critique, what changed, and what you chose not to change and why.

## Deliverables (all in `design/review/astra-6.3/`)

- `plan-A.md`, `plan-B.md`, `plan-C.md`: the final plans, written in simplified Chinese (technical terms, token names and values may stay in English). Concrete and specific: px, hex/oklch, ms, easing curves; no vague adjectives without values.
- `rounds/plan-{A,B,C}-round-{1,2,3}.md`: the review notes.
- `comparison.md`: a short comparison of the three (who each suits, cost to build, risk) and your recommendation.
- Optional but welcome: static HTML mockups in `mockups/` (self-contained HTML/CSS, one per plan, showing the chat screen with composer, a task card, a member card, a decision card in both themes). Use the real avatar/icon SVGs from `apps/gui/src/design/lib/` where you can, rather than inventing new ones.
- When everything above is written, create the empty file `design/review/astra-6.3/DONE` as the very last step.

Do not commit; the reviewer commits. Do not run the app's dev server against the user's real daemon. Do not create anything outside `design/review/astra-6.3/`.
