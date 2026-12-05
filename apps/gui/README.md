# Quattro GUI

Tauri 2 + React 19 + Vite. Talks to the `quattro` daemon over HTTP + SSE.

## Layout

```
src/
  main.tsx            entry: fonts, design-system scripts, styles/index.css, <App />
  app/                window shell: App, TitleBar, Rail, GroupHeader, Palette, NewGroup
  features/
    chat/             ChatView, MessageRow, Markdown, Files, Typing, Composer
    panel/            side panel: members, decisions waiting on the boss, GroupSettings
    board/            Board, TaskSheet
    members/          MemberPage, MemberConfig, Recruit, model pickers (setup) + model cache (models)
  ui/                 primitives: Seg, Select, Dialog, Confirm, Field, Label, Key
  lib/                api client + types, store, text formatting
  design/             React bindings for the drawn assets (icons, avatars, marks) and the drawing libraries
  styles/             design system CSS (tokens, base, controls, identity, gauge, overlays, focus)
                      and index.css, which imports every stylesheet in cascade order
```

Each feature keeps its stylesheet next to its components (`features/chat/chat.css`, …);
`styles/index.css` is the only place that decides their order.

## Scripts

```
pnpm dev            vite dev server (pnpm tauri dev runs the app)
pnpm check          typecheck + eslint + stylelint + prettier --check
pnpm lint:fix       eslint --fix and stylelint --fix
pnpm format         prettier --write
```

Rust (from the repo root): `cargo fmt --all --check` and `cargo clippy --workspace --all-targets -- -D warnings`.
