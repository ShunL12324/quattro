# Is work with several agents worth it?

Three real tasks in a clone of this repository, fixed at `cb6e931`, done by one Claude session alone or by Next.

```
node app/scripts/bench/run.mjs solo 2
node app/scripts/bench/run.mjs next 2 --core path/to/quattro.exe
```

| Task | What it shows                                                                           |
| ---- | --------------------------------------------------------------------------------------- |
| 1    | one small bug: what Next adds when there is nothing to split                            |
| 2    | three parts in files of their own and a command on top: what working side by side saves |
| 3    | one change; the boss asks about it after 45 s, and for something unrelated after 90 s   |

- `tasks/` is what the boss writes, word for word. `checks/` are tests the agents never see; they run on what is in
  the project's folder at the end, together with `pnpm check`. `pass` needs both.
- The boss of the script answers every question with "you decide", and counts it (`asked`).
- `minutes`: from the post to the last thing done. `priced`: input tokens, with cache writes at 2, cache reads at 0.05
  and output at 5. Tokens come from Claude Code's transcripts, subagents included, the same way for both.
- `answeredAfter`: seconds until the question in the middle of task 3 had its answer.
- `changedTwice`: files changed on more than one merged branch.
- Everything goes to `$BENCH_DIR` (or the temp folder), with `result.json` and what was said. Delete it by hand.
- Model and effort are this computer's defaults. Compare only runs of the same model, and at most two at a time.

## Baseline, 2026-12-24

Claude Opus 5.6, one run each, two at a time. "Next 0.2.0" is step 1: the moderator does everything itself.

| Run                | Minutes | New input |  Cached | Output |  Priced | Hidden checks | Question in the middle |
| ------------------ | ------: | --------: | ------: | -----: | ------: | ------------- | ---------------------- |
| 1, alone           |     0.7 |    46,571 | 104,632 |  2,244 | 109,586 | 3/3           |                        |
| 2, alone           |     4.6 |    93,220 | 465,010 | 25,511 | 337,228 | 44/44         |                        |
| 3, alone           |     2.6 |    37,428 | 272,514 |  9,871 | 137,819 | 5/5           | never answered         |
| 1, with Next 0.2.0 |     1.4 |    38,707 | 345,913 |  4,806 | 118,724 | 3/3           |                        |

`pnpm check` passed and nobody asked the boss anything in all four.
