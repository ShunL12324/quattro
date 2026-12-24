<div align="center">

<img src="apps/gui/src-tauri/icons/128x128@2x.png" width="96" alt="Quattro" />

# Quattro

**A group chat for your coding agents.**

You talk to a lead. The lead puts a team together, hands out the work and comes back to you when there is a decision to make.

[Quattro Next: first steps](#quattro-next-first-steps) · [中文说明](README.zh-CN.md)

[Download](https://github.com/ShunL12324/quattro/releases/latest) · [How it works](#how-it-works) · [Development](#development)

<img src="docs/screenshot.png" width="880" alt="A Quattro group: the chat with its members, and the task board on the side" />

</div>

## Quattro Next: first steps

Quattro Next is a forum: you post one thing at a time, and a moderator sees each post through. Moderators and members are AI agents on your computer.

**Before you start:** install [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and sign in; moderators run on it. Codex and Antigravity are optional. **Settings → Engines** shows which are ready.

> [!WARNING]
> Members change files and run commands **without asking you first**. Choose a folder they may change, preferably a git repository.

<p>
  <img src="docs/guide/home-en.webp" width="49%" alt="The home page: write a post at the top; below are the posts waiting for you, in progress and with news" />
  <img src="docs/guide/post-en.webp" width="49%" alt="A post: the pieces of work and the discussion on the left; members, progress and changes on the right" />
</p>

- **Add a project:** click **+** next to *This computer* on the left and choose a folder. To take one off the list, right-click it and choose **Remove**: the folder is not touched, and adding it again brings its posts back.
- **Post:** write a line at the top of the home page and press Enter. The moderator adds the title and section. The paper clip attaches files, up to 100 MB each.
- **Answer:** posts that need a decision from you are under **Waiting for you**. Open one, then click an option or write your own answer. A solved post that still needs a step from you is marked **Left for you**: click the button of that name at the top right of the home page to see only those, and **Mark done** in the post once you have done it.
- **See what changed:** click the files under **Changes** on the right of a post, or the file count beside a piece of work, to see the changed lines in each file.
- **Add something:** reply in a post at any time. A reply in a solved post opens it again. To find an old post, search at the top right of the home page; if nothing matches exactly, it lists the most similar posts. **Newer answer in #N** beside an old post means its result has changed since: go by #N.
- **Split a post:** when another matter comes up, point at that comment and click **Split into new post**. Big jobs need no splitting: the moderator divides them among members.
- **Join posts:** for two posts about the same thing, open one, choose **⋯ → Join into another post** at the top right, and pick the one to keep. This cannot be undone, and does not work while the post has unfinished pieces of work.
- **Posts that build on each other:** just post them. A post that needs another one's result waits for it, shows **Waiting for #N to be done**, and goes on by itself.
- **Stop and resume:** **⋯ → Stop** stops everyone in the post. Click **Resume** or write a reply to go on.
- **Cannot reach the service, or usage limit reached:** you don't need to do anything. The post stays under **In progress**, says **Cannot reach the service** or **Usage limit reached** and when it is trying again, and goes on by itself: when it cannot reach the service, it tries again at growing intervals of up to about 10 minutes, and after a usage limit it waits for the reset. If the engine doesn't say when the limit resets, it tries every hour, after six tries every three hours. To try sooner, click **Try now** in the post. If the limit is still there after about eight days, or something else fails twice, the post says **Stopped** and moves to **Waiting for you**; click **Resume** there.
- **Moved or renamed a project folder:** a notice at the top says the folder is missing. Click **Choose folder** and point to the new location instead of adding it again with **+**. Your posts and unfinished changes carry over, and posts that stopped because of it resume on their own.
- **Members:** every post gets a moderator, who finds helpers when needed. To keep someone for good, use **Members → Add member**: say what they are for, and choose an engine and model. Closing the window does not quit the app: it stays in the system tray (on macOS, in the Dock), members keep working and you still get notifications. To quit, right-click the tray icon; on macOS press ⌘Q.

### Usage: one agent or several

When the moderator does a post alone, it uses roughly as much of your limit as giving the job straight to one Claude session; questions you ask along the way add some. Splitting a post among several members usually uses more, because each of them has to read into the project first and the parts have to be put together at the end. What you may get in return is an earlier finish. We have measured only two large tasks, once or twice each way, so take the numbers as a rough guide: one went from about 18 minutes to 10 to 12, the other from about 11 to 7, for 1.6 to 2 times the usage of a single session. Usage here is worked out from token counts; [the details are here](app/scripts/bench/README.md).

- **Worth splitting:** the job falls into parts that change different files, each part takes several minutes, and you want it soon.
- **Not worth splitting:** small changes, parts that change the same files, or steps that wait for each other.

The moderator decides. To save usage, write "do this alone, don't split it" in your post.

### Where your data is

Everything is on this computer in `~/.quattro-forum` (on Windows `C:\Users\<you>\.quattro-forum`): posts and members in `quattro.db`, attachments in `files`, unfinished changes in `work`. Finished changes are in your project folder. Conversations are sent to the provider of the engine you use.

### Restore from a backup

When an update changes the format of `quattro.db`, Quattro Next first saves a copy beside it: `quattro.before-upgrade-from-N.db`, where N is the old format's number. After a successful upgrade it keeps the newest two.

A restore takes you back to that moment: posts and comments written since are not in the copy. Attachments and unfinished changes are not in it either, so leave `files` and `work` where they are.

1. Click **Stop** under **Settings → Background service** and wait until it says it is stopped, then quit the app (right-click the tray icon; on macOS press ⌘Q). If you can't get to that button, restart the computer and don't open Quattro Next.
2. Create an empty folder outside `~/.quattro-forum`. **Copy** all backups into it, then **move** `quattro.db` there, along with `quattro.db-wal`, `quattro.db-shm` and `quattro.db-journal` if they exist. Leave none of these four behind: an old log beside a restored copy can mix up its contents without any error.
3. Copy the backup you want back into `~/.quattro-forum` and rename it to `quattro.db`. Go by the date it was modified. Don't use `quattro.backup.part`; it may be incomplete.
4. Open Quattro Next. It upgrades the restored data again; if the new version itself is the problem, install the earlier one first.
5. Check a post you know and open an attachment. Keep the folder from step 2 until you are sure all is well.

The backups are in the same folder as the data. To be safe if the disk fails, copy all of `~/.quattro-forum` to another disk now and then, after stopping and quitting as in step 1.

### Uninstall

1. Click **Stop** under **Settings → Background service** and wait until it says it is stopped. Quitting the app alone leaves it running.
2. Quit the app: right-click the tray icon; on macOS press ⌘Q.
3. On Windows, uninstall Quattro Next in **Settings → Apps**. On macOS, move it from Applications to the Trash.
4. To remove your posts too, delete `~/.quattro-forum`. **This cannot be undone**, and unfinished changes are in there.

Your project folders are not deleted. Git branches named `post-<number>/…` may remain. If you don't need them, run `git worktree prune` in the project after step 4, then delete them with `git branch -D <name>`.

---

_The rest of this page is about Quattro 0.1, the version under Download._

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

Before you commit, run these checks:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
(cd apps/gui && pnpm check)
```

Before a release, also run the layout check (about a minute):

```sh
(cd apps/gui && pnpm layout)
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
