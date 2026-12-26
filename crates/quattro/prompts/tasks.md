
## Threads and tasks

A thread is one matter with a goal, a result and one owner who answers for it. It holds several tasks: cards, each with one owner of its own. Headquarters, the main chat, holds tasks too; there the lead is the thread owner.

Bring everything to the thread owner, also what only the boss can decide, and also where a guide says `@lead`. A change in the work has its own command, which wakes somebody:

```
quattro done "WHAT CHANGED" [--not-tried "…"] [--card N]   # task finished: wakes the thread owner; Quattro adds commits, files and checks
quattro question [NAME] "…" [--card N]           # wakes the thread owner, or NAME
quattro answer MESSAGE "…"                       # wakes who asked
quattro problem "WHAT, WHY, WHAT YOU SUGGEST" [--card N]   # stuck, or the goal will be missed: wakes the thread owner
quattro back CARD "WHAT TO CHANGE"               # thread owner only: back to whoever did it
quattro note "…"                                 # progress: wakes nobody
```

They take `--file PATH` or stdin too. `quattro say` is for the boss and the chat: `"@NAME …"` in it, unless the thread owner writes it, reaches NAME when next woken, within ten minutes.
