<div align="center">

<img src="apps/gui/src-tauri/icons/128x128@2x.png" width="96" alt="Quattro" />

# Quattro

**A group chat for your coding agents.**

You talk to a lead. The lead puts a team together, hands out the work and comes back to you when there is a decision to make.

[Download](https://github.com/ShunL12324/quattro/releases/latest) · [How it works](#how-it-works) · [Development](#development)

<img src="docs/screenshot.png" width="880" alt="A Quattro group: the chat with its members, and the task board on the side" />

</div>

## What it does

Every group belongs to a project folder. Members are agents running on **Claude Code**, **Codex** or **Antigravity**. They work in that folder and talk in one chat, the way a small team would.

- **The lead delegates.** Describe what you want. The lead recruits members, splits the work and assigns it. If you want the lead to do something itself, say so.
- **Members talk to each other.** An `@name` wakes that member. They report back, review each other's work and hand off tasks.
- **Decisions come to you.** Questions only you can answer wait under *Needs your decision* until you answer.
- **You see the work.** The side panel has four tabs: tasks, changes, files and settings.
  - **Tasks:** the task board.
  - **Changes:** each turn's file changes, with diffs.
  - **Files:** the project folder as a tree.
  - **Settings:** the group's settings.
- **Messages carry images and files.** When an agent links a screenshot or a file, the chat shows it at that point in the text.
- **English and Simplified Chinese.** The app follows your system language; change it in Settings.
- **Members are long-lived sessions.** A message that comes in mid-turn reaches the member at once. A member that is idle for 30 seconds is put away to free memory, and the conversation picks up where it left off.

## Install

Download the latest build from [Releases](https://github.com/ShunL12324/quattro/releases/latest):

| Platform | File |
| --- | --- |
| Windows | `Quattro_x.y.z_x64-setup.exe` |
| macOS (Apple silicon) | `Quattro_x.y.z_aarch64.dmg` |

The app updates itself. When a new release is out, an **Update** button shows up in the title bar. You can also check in Settings.

> [!NOTE]
> The macOS builds are not notarized. If macOS says the app is damaged, run
> `xattr -dr com.apple.quarantine /Applications/Quattro.app` once.

**Requirements:** at least one engine installed and signed in:

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`)
- [Codex CLI](https://github.com/openai/codex) (`codex`)
- [Antigravity](https://antigravity.google) (`agy`)

Quattro runs them under your own accounts and subscriptions.

> [!WARNING]
> Agents run **without permission prompts**, with full access to the group's folder. Give a group a folder you are comfortable letting them change, preferably a git repository.

## How it works

```
Desktop app  ── HTTP · SSE ──▶  quattro daemon  ── sessions ──▶  claude --bg
Tauri, React                    Rust, SQLite                     codex app-server
                                127.0.0.1:47821                  agy acp
                                      ▲                              │
                                      └──── quattro say / ask ───────┘
```

- **The daemon** keeps the groups, messages and task board in SQLite (`~/.quattro`, or `$QUATTRO_HOME`). It decides who runs, and it keeps one long-lived session per member. It runs on after the window closes, so the team keeps working. It listens on 127.0.0.1:47821, or on a free port when that one is taken, and writes the port it got to `~/.quattro/daemon.json` for the app and the CLI.
- **Agents act through the `quattro` CLI**, which is bundled with the app:

| Command | What it does |
| --- | --- |
| `quattro say` | Posts to the chat. `@name` wakes a member. `--attach` adds files. |
| `quattro ask` | Asks you for a decision (lead only). |
| `quattro read` / `team` | Shows unread messages / who is doing what. |
| `quattro board` / `card …` | Shows the task board / changes a card. |
| `quattro recruit` / `dismiss` | Adds or removes members (lead only). |

- **Attachments** are kept in `<project>/.quattro/attachments/`.

## Development

You need Rust 1.93 or later, Node 22 and pnpm 10.

```sh
cd apps/gui
pnpm install
pnpm tauri dev          # the app, with a debug daemon on port 47821
```

The repository has two parts:

```
crates/quattro     daemon + CLI (axum, rusqlite, tokio)
apps/gui           desktop app (Tauri 2, React 19, Vite)
```

One command checks all code: formatting, lint rules, types and tests, for Rust, the web UI and the
scripts. CI runs the same.

```sh
node scripts/check.mjs --quick    # while you work: without the Rust tests and the check for the other system
node scripts/check.mjs            # everything, before you hand in
```

On Windows the whole command also checks the macOS code; it needs `rustup target add aarch64-apple-darwin`
once. What no tool can check is in [docs/code-style.md](docs/code-style.md).

Before a release, also run the layout check (about two minutes):

```sh
(cd apps/gui && pnpm layout)   # one part: --only "threads,settings" --in "dark 1440"; names: --list
```

It builds the app, starts a throwaway daemon with sample data (its own folder and port; no engine
ever runs), and visits the main screens in dark and light at 960×600 and 1440×900. It reports parts
that should share an edge but don't, text that overflows or is cut without an ellipsis, overlapping
siblings, rows off the 32/36/44 scale, icons off the centre of their text line and uneven corners.
Each finding gets a cropped screenshot in `apps/gui/layout-report/report.md`. Screens and states
live in `scripts/layout/scenarios.mjs`. It uses Chrome (or Edge) and the daemon from `QUATTRO_BIN`
when set; otherwise whichever of `target/release` and `~/.quattro/bin` matches the app's version,
or the newer of the two (it prints which one it took).

### Translations

Text the app shows lives in `apps/gui/src/i18n/locales/<locale>/<area>.json`, one file per area of the app. English is the reference: it types every key, and `pnpm check` holds the other languages to the same keys, plural forms and placeholders. The check also fails on text a user reads that is written in the code.

- **New text:** add the key to every locale, run `pnpm i18n:types` (it regenerates the key types), then use it with `useTranslation("<area>")`. A missing `{{placeholder}}` argument is a type error.
- **A daemon error or chat notice the app should translate:** give it a code (`crates/quattro/src/coded.rs`) and a key with that name in `errors.json` or `notices.json`.
- **A new language:** copy `locales/en` to `locales/<locale>`, translate it, and add the locale to `LOCALES` in `src/i18n/index.ts`.

Agents always get English instructions and CLI output, and reply in the language you write in.

### Releasing

```sh
node scripts/release.mjs 0.2.0
```

The script:

1. Sets the version everywhere.
2. Commits.
3. Tags `v0.2.0` and pushes the tag.
4. Starts the Release workflow on master for that tag (`gh workflow run`, so the GitHub CLI must be signed in).

[The Release workflow](.github/workflows/release.yml) then:

- Builds Windows x64 and macOS (Apple silicon), with the daemon bundled.
- Signs the update packages.
- On macOS, signs the app and its daemon with the Developer ID certificate, so folder permissions survive updates, and notarizes them when Apple accepts the API key (a refused notarization is a warning; the signed build still ships) (secrets `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_PRIVATE_KEY`; without them the macOS build is only ad-hoc signed).
- Publishes the release with the `latest.json` that installed apps check for updates.

Before a release goes out, while it is still a draft, try its packages:

```sh
gh workflow run install-check.yml --ref v0.2.0 -f version=0.2.0
```

[The Install check](.github/workflows/install-check.yml) updates the version before it, removes the new one and installs it again on GitHub's Windows, and opens the dmg on GitHub's Mac. Its report has pictures of every step.
