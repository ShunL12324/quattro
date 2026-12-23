# Is work with several agents worth it?

Four real tasks in a clone of this repository, fixed at `cb6e931`, done by one Claude session alone or by Next.

```
node app/scripts/bench/run.mjs solo 2
node app/scripts/bench/run.mjs next 2 --core path/to/quattro.exe
```

| Task | What it shows                                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------------------------------ |
| 1    | one small bug: what Next adds when there is nothing to split                                                             |
| 2    | three parts in files of their own and a command on top: what working side by side saves                                  |
| 3    | one change; the boss asks about it after 45 s, and for something unrelated after 90 s                                    |
| 4    | four large parts that share nothing and a command on top, 18 minutes for one session; the boss breaks in at 60 and 180 s |
| 5    | the same shape as 4, other parts (written while the way pieces come together was changed; 4 was not looked at)           |

- `tasks/` is what the boss writes, word for word. `checks/` are tests the agents never see; they run on what is in
  the project's folder at the end, together with `pnpm check`. `pass` needs both.
- The boss of the script answers every question with "you decide", and counts it (`asked`).
- `minutes`: from the post to the last thing done. `priced`: input tokens, with cache writes at 2, cache reads at 0.05
  and output at 5. Tokens come from Claude Code's transcripts, subagents included, the same way for both.
- `answered`: how many of the things the boss said in the middle got an answer; `answeredAfter`: seconds until each did.
- `phases` (Next, `null` if the post was not split), in minutes that add up to the whole: `split` until the first piece
  is given out, `open` while owners' sessions start and none has answered, `work` while an owner works, `merge` while
  the moderator alone is busy, `wrap` after the last piece. `sideBySide`: owners' work over the time it took.
- `changedTwice`: files changed on more than one merged branch.
- Everything goes to `$BENCH_DIR` (or the temp folder), with `result.json` and what was said. Delete it by hand.
- Model and effort are this computer's defaults. Compare only runs of the same model, and at most two at a time.

## Results, 2026-12-24

Claude Opus 5.6, one run each, at most two at a time, on a computer that others worked on too: differences of 20 to 30%
say nothing. "Next 0.2.0" is step 1, where the moderator does everything itself. "Next 0.3.0" is step 2, which can split
a post; **it split none of the four.**

| Run                 | Minutes | New input |    Cached |  Output |    Priced | Hidden checks | Answered | After (s)  |
| ------------------- | ------: | --------: | --------: | ------: | --------: | ------------- | -------- | ---------- |
| 1, alone            |     0.7 |    46,571 |   104,632 |   2,244 |   109,586 | 3/3           |          |            |
| 1, with Next 0.2.0  |     1.4 |    38,707 |   345,913 |   4,806 |   118,724 | 3/3           |          |            |
| 1, with Next 0.3.0  |     0.7 |    33,981 |   188,759 |   2,860 |    91,690 | 3/3           |          |            |
| 2, alone            |     4.6 |    93,220 |   465,010 |  25,511 |   337,228 | 44/44         |          |            |
| 2, with Next 0.3.0  |     3.7 |    69,039 |   475,155 |  24,972 |   286,681 | 44/44         |          |            |
| 3, alone            |     2.6 |    37,428 |   272,514 |   9,871 |   137,819 | 5/5           | 1/2      | never, 64  |
| 3, with Next 0.3.0  |     2.9 |    53,457 |   470,393 |  12,190 |   191,367 | 5/5           | 2/2      | 66, 78     |
| 4, alone            |    18.2 |   163,180 | 1,543,479 | 116,496 |   985,982 | 85/85         | 1/2      | never, 329 |
| 4, with Next 0.3.0* |    17.6 |   169,066 | 1,376,003 | 117,551 |   994,665 | 85/85         | 2/2      | 580, 876   |
| 4, with Next 0.4.0† |    36.9 |   576,088 | 9,016,972 | 281,691 | 3,011,251 | 85/85         | 2/2      | 10, 5      |

`pnpm check` passed and nobody asked the boss anything in all of them.

\* Its core was stopped by mistake after 11 minutes and started again about two minutes later. The session worked on
meanwhile, so the numbers should be close, but measure it again.

† The first one that was split: five pieces, four at once, given out after 0.8 minutes. About ten minutes were lost to the
model's service (an answer that stopped, then a session that did not come up), so some 27 minutes without them: still
slower than one session, at three times the price. The slowest of the four parts took 18 minutes with its review, as
long as one session needs for everything; each owner tests and measures far more than one session does.
