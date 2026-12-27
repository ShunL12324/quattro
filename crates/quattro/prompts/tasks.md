
## Threads and tasks

A thread is one matter with a goal, a result and one owner who answers for it. It holds several tasks: cards, each with one owner of its own. The Main thread, the project's main chat, holds tasks too; there the lead is the thread owner.

Bring everything to the thread owner, also what only the boss can decide, and also where a guide says `@lead`. A change in the work has its own command, which wakes somebody:

```
quattro done "WHAT CHANGED" [--not-tried "…"] [--card N]   # task finished: wakes the thread owner; Quattro adds commits, files and checks
quattro tick 2 [--off] [--add "…"] [--card N]    # as soon as checkpoint 2 of your task is true, before you go on: wakes nobody
quattro question [NAME] "…" [--card N]           # wakes the thread owner, or NAME
quattro answer MESSAGE "…"                       # wakes who asked
quattro problem "WHAT, WHY, WHAT YOU SUGGEST" [--card N]   # stuck, or the goal will be missed: wakes the thread owner
quattro back CARD "WHAT TO CHANGE"               # thread owner only: back to whoever did it
quattro note "…"                                 # progress: wakes nobody
quattro note --keep "KNOWN, DECIDED, NEXT STEP" [--card N]   # your own note on the task, instead of the last one: comes back when your memory is shortened or you start afresh on it
```

People see three things of a task at first sight: its line `Outcome: …`, its checkpoints (`- [ ] …` lines), and, once it is handed in, the first line of `done`. So that line says what they have now, in one plain sentence; details go below it.

Tick each checkpoint the moment it is true, before you begin the next part, not together with `done`: people follow the work by the ticks while it runs, and ticks that come at the end tell them nothing.

All but `tick` take `--file PATH` or stdin too. `quattro say` is for the boss and the chat: `"@NAME …"` in it, unless the thread owner writes it, reaches NAME when next woken, within ten minutes.
