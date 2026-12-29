<div align="center">

<img src="apps/gui/src-tauri/icons/128x128@2x.png" width="96" alt="Quattro" />

# Quattro

**A desktop workspace for teams of coding agents.**

Run **Claude Code**, **Codex**, and **Antigravity** agents side by side in your own repositories. Split work into separate threads, track tasks and diffs in one window, and step in when a decision waits for you.

[Download](https://github.com/ShunL12324/quattro/releases/latest) · [First steps](#first-steps) · [How it works](#how-it-works) · [Development](#development)

<img src="docs/screenshot.png" width="880" alt="Quattro workspace showing projects, threads, conversation with a decision request, and the task panel" />

</div>

## What it does

Quattro is for developers who run multiple coding agents on real projects and want one place to coordinate them without mixing unrelated work into a single chat.

- **Projects and threads.** Each project points to a local folder (typically a git repository). Separate threads keep independent topics, goals, task lists, and conversations apart alongside the Main thread.
- **Mixed-engine teams.** Recruit members on **Claude Code**, **Codex**, or **Antigravity** under your own accounts and subscriptions. A lead splits work and delegates; members mention each other with `@name`, review changes, and hand off tasks.
- **Decisions in one place.** Questions only you can answer wait under **Decisions** (*Waiting for you*) with structured options until you respond.
- **Isolated branches and worktrees.** Agents can work in per-task git branches and worktrees (`quattro worktree`, `quattro merge`) so parallel changes stay separate until reviewed.
- **Three-part side panel (Members, Tasks, Project).**
  - **Members:** live 3D view of who is working, waiting, or idle across threads, plus the team roster.
  - **Tasks:** tasks, subtasks, dependencies, and live checkpoints.
  - **Project:** five tabs — **Changes** (uncommitted and branch diffs across the repo and worktrees), **Commits** (git history and branch graph), **Files** (project tree and viewer), **Knowledge** (versioned Markdown notes injected when members wake up), and **Settings** (project settings and message channel).
- **Long-lived sessions.** Messages arriving mid-turn reach the agent right away. Idle members sleep to free memory and resume where they left off.
- **Remote control and WeChat.** Access projects on another machine over your local network (LAN TLS + mDNS pairing), or connect a **WeChat** message channel to receive pushed decisions and reply from your phone.
- **Usage, themes, and languages.** Token usage and quota tracking per engine and member, dark and light themes, and English / Simplified Chinese UI.

## Install

Download the latest installer from [Releases](https://github.com/ShunL12324/quattro/releases/latest):

| Platform | File |
| --- | --- |
| Windows (x64) | `Quattro_x.y.z_x64-setup.exe` |
| macOS (Apple silicon) | `Quattro_x.y.z_aarch64.dmg` |

macOS builds are signed with a Developer ID certificate and notarized by Apple.

The app updates itself. When a new version is published, an update prompt appears in the sidebar (or check in **Settings → Updates**). Running agent turns continue through the update and hand over to the new background service once installed.

### Supported engines

Install and sign in to at least one supported CLI agent. Quattro runs them under your own accounts and subscriptions:

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`)
- [Codex CLI](https://github.com/openai/codex) (`codex`)
- [Antigravity](https://antigravity.google) (`agy`)

> [!WARNING]
> Agents run **without permission prompts** and can read and modify files in the project folder (and other folders on the machine). Use git repositories you are comfortable letting them change; if you want approval before edits, tell the lead *"plan first, wait for my OK"*.

## First steps

1. Open Quattro and check **Settings → Engines** to confirm at least one engine shows as *Available*.
2. Click **+** beside **This computer** to create a project, pick a local git repository folder, and choose the engine for your lead (or keep the default).
3. Describe what you want in the Main thread. The lead plans the work, recruits members or opens threads as needed, and sends choices to **Decisions** when your call is needed.
4. Follow progress in **Tasks**, **Changes**, and **Commits**, and review diffs before merging.

## How it works

```
Desktop app  ── HTTP · SSE ──▶  quattro background service  ── sessions ──▶  claude --bg
Tauri 2, React 19               Rust, SQLite                                 codex app-server
                                127.0.0.1:47821                              agy acp
                                           ▲                                       │
                                           └────────── quattro CLI ────────────────┘
```

- **The background service** (`quattro daemon`) stores projects, threads, messages, tasks, and knowledge in SQLite (`~/.quattro`, or `$QUATTRO_HOME`). It schedules turns, manages one long-lived session per member, and keeps running after you close the window so work continues. It listens on `127.0.0.1:47821` (or a free port if taken) and writes the active port to `~/.quattro/daemon.json`.
- **The `quattro` CLI** is bundled with the app and used by agents (or from a terminal):

| Command | What it does |
| --- | --- |
| `quattro say` / `ask` | Post a message (`@name` wakes a member, `--attach` adds files) or request a decision from the user. |
| `quattro thread` | Open, inspect, update, merge, or close threads within a project. |
| `quattro plan` | Write or update a thread's linked steps and checkpoints. |
| `quattro board` / `card` | View the task board or create, assign, and move cards. |
| `quattro done` / `tick` | Hand in finished work or tick completed checkpoints. |
| `quattro worktree` / `merge` | Create an isolated branch/worktree for a task, or merge and clean up after review. |
| `quattro team` / `recruit` / `now` | Inspect who is free or busy, and add or configure team members. |
| `quattro lib` | Read, search, and update project knowledge notes. |
| `quattro wake` / `heavy` | Schedule wake-ups, or run builds and tests so that Quattro knows of them. |

- **Attachments** are stored in `<project>/.quattro/attachments/`.

## Development

Requirements: **Rust 1.93.0** (pinned in [`rust-toolchain.toml`](rust-toolchain.toml)), **Node 22**, and **pnpm 10**.

```sh
cargo build -p quattro  # build the background service binary first
cd apps/gui
pnpm install
pnpm tauri dev          # desktop app with a debug background service on port 47821 (or a free port)
```

Repository layout:

```
crates/quattro     background service + CLI (axum, rusqlite, tokio)
apps/gui           desktop app (Tauri 2, React 19, Vite)
design             design system tokens and kit CSS
scripts            repo checks, install checks, and release scripts
docs               code style guide and documentation assets
```

### Checks

One command checks formatting, lint rules, types, and tests across Rust, the frontend, and scripts (CI runs the same):

```sh
node scripts/check.mjs --quick    # fast loop: skips Rust tests and cross-OS macOS clippy
node scripts/check.mjs            # full check before handing in
```

Outside macOS (Windows and Linux), the full check also runs Clippy against macOS code; run `rustup target add aarch64-apple-darwin` once. Conventions that no automated check enforces are documented in [docs/code-style.md](docs/code-style.md).

To run the automated layout check (builds the frontend, starts a throwaway background service with sample data, and checks dark/light themes at `960×600` and `1440×900`):

```sh
(cd apps/gui && pnpm layout)   # filter with --only "threads,settings" --in "dark 1440"; --list shows all
```

### Translations

UI strings live in `apps/gui/src/i18n/locales/<locale>/<area>.json` (`en` and `zh-CN`). English is the reference: `pnpm check` in `apps/gui` verifies every other locale matches its keys, plural forms, and placeholders.

- **Add text:** add the key to every locale, run `pnpm i18n:types` in `apps/gui`, then read it with `useTranslation("<area>")`.
- **Add a background-service notice or error:** give it a code in `crates/quattro/src/coded.rs` and add the matching key in `notices.json` or `errors.json`.
- **Add a language:** copy `locales/en` to `locales/<locale>`, translate it, and register it in `LOCALES` in `apps/gui/src/i18n/index.ts`.

### Releasing

Development lands on `threads` / `master`; releases are cut from the `stable` branch (`0.1.x`) so installed apps update only to tested builds.

```sh
node scripts/release.mjs 0.1.x
```

The script updates the version in `Cargo.toml`, `package.json`, and `tauri.conf.json`, commits, tags `v0.1.x`, and pushes. By default it starts nothing on GitHub — Windows and macOS installers are built locally, signed (and notarized on macOS), and uploaded to a draft release before publishing. Pass `--github` to trigger [`.github/workflows/release.yml`](.github/workflows/release.yml) on GitHub Actions instead (requires `gh` signed in).

Before publishing a draft release, verify install, update, and uninstall on clean GitHub runners:

```sh
gh workflow run install-check.yml --ref v0.1.x -f version=0.1.x
```

## License

[MIT](LICENSE)
