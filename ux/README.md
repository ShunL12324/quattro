# UX loop

Quattro improves itself in rounds: first-time users try it, their experience becomes a report,
the team decides what to change, the changes land, and the next round checks again.

Stop rule: stop when a round finds no 阻断/严重 problem, or after 3 rounds; then report to the boss.

## A round

1. **Environments** — `node ux/env.mjs up <N>` (needs `cargo build --release -p quattro`).
   Ten isolated environments: each tester gets an empty daemon (own data dir and port), a small
   sample project in a git repo, and its own headless Chrome session. The GUI is served by a
   dev server on :1430 and opened as `?daemon=<port>&token=<token>`. `env.json` lists everything.

2. **Ten first-time users** — ten `ux-tester` agents (.claude/agents/ux-tester.md) in parallel.
   Each gets only: `brief.md` (one sentence), its persona line from `personas.md`, its project
   folder, its session name, the URL, and the browser directory. Nothing about how the app
   works. Their tools are limited by `guard.mjs` to driving their browser session and reading
   their own screenshots — no code, no files.
   Prompt template:

   ```
   <brief.md>
   你是：<persona k>
   你的项目文件夹：<project>（可以让团队在这里干活）
   打开方式：cd "<browserDir>" && playwright-cli -s=<session> open "<url>"
   之后每条命令都用：cd "<browserDir>" && playwright-cli -s=<session> <command>
   ```

   Each report is saved as `rounds/<N>/t<k>.md` (screenshots stay in ux/.browser, gitignored).

3. **Experience report** — `rounds/<N>/report.md`, written by Claude from the ten reports:
   one entry per distinct problem (merged across testers), with how many testers hit it,
   their severity, category (a 界面 / b 动效 / c 信息 / d 操作), the clearest description and
   quotes, and evidence. Then what worked, and each tester's one-line feeling.
   A problem is ranked by severity first, then by how many testers hit it.

4. **Review** — Astra (codex gpt-6.2-astra), Neon (antigravity gemini-4-neon) and Carbon
   (antigravity gemini-4-carbon) each read the report (and may read code and use the app) and
   write `rounds/<N>/review-<name>.md`: for every entry 做 / 不做 / 以后, why, and for 做 the
   smallest change that fixes it. Claude writes `review-claude.md` the same way.
   Product rules the boss already set (see project memory) are not up for debate.
   Start them with `orca orchestration worker-start` using `ux/review-spec.md`. Codex (Astra)
   often leaves the spec unsent in its input: read its terminal right after starting
   (`orca terminal read --terminal <handle>`) and, if the prompt is still in the input line,
   `orca terminal send --terminal <handle> --enter`.

5. **Decisions** — `rounds/<N>/decisions.md`: an entry is done when most reviewers say 做;
   where they disagree, Astra's and Claude's views decide. Each decision says what changes and
   how it will be checked.

6. **Tell the boss** — a short plain-text summary (decided / not doing / why) over WeChat and
   in the terminal; full files in the repo.

7. **Build** — implement the decisions, `pnpm check` + `cargo fmt --check` + `cargo clippy -D
warnings`, verify each change in the app, commit `ux round <N>: …`, push.

8. **Tear down** — `node ux/env.mjs down <N>`. Next round starts from step 1.
