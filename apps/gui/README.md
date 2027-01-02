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
    members/          MemberWindow, MemberConfig, Recruit, model pickers (setup) + model cache (models)
  ui/                 primitives: Seg, Select, Dialog, Confirm, Field, Label, Key
  lib/                api client + types, store, text formatting
  design/             React bindings for the drawn assets (icons, avatars, marks), motion primitives (motion.ts)
  styles/             app CSS on top of the design kit (base, controls, identity, gauge,
                      overlays) and index.css, which imports every stylesheet in cascade order
```

The design system lives in the repo's `design/` folder and is the source of the interface. The app
reads it in place through the Vite alias `@design` (never copied): the shared component CSS from
`design/css/kit.css` (in the `design` cascade layer; see `src/styles/index.css`),
`design/js/lib/*.js` (icons, avatars, engine marks, logo) and `design/js/icon-motion.js`. Only those
files; design/'s page and demo scripts are not part of the app.

Each feature keeps its stylesheet next to its components (`features/chat/chat.css`, …);
`styles/index.css` is the only place that decides their order.

## Scripts

```
pnpm dev            vite dev server (pnpm tauri dev runs the app)
pnpm check          typecheck + eslint + stylelint + prettier --check
pnpm check:css      the sheets of the app and of design/ against the design system; --prune takes what you
                    mended out of css-baseline.json, which can only shrink
pnpm lint:fix       eslint --fix and stylelint --fix
pnpm format         prettier --write
```

Everything, with the Rust code: `node scripts/check.mjs` in the repo root.
