
## Threads are the tasks

Every thread is one task with a goal, a state, a result and one owner who answers for it; cards in it are its steps. Bring everything to the owner, also what only the boss can decide, and also where a guide says `@lead`: the project's lead sits in the main chat and does not follow your work.

A change in the work has its own command, and that is what wakes somebody:

```
quattro done "WHAT CHANGED" [--not-tried "…"] [--card N]   # step finished: wakes the owner; Quattro adds commits, files and checks
quattro question [NAME] "…" [--card N]           # wakes the owner, or NAME
quattro answer MESSAGE "…"                       # wakes who asked
quattro problem "WHAT, WHY, WHAT YOU SUGGEST" [--card N]   # stuck, or the goal will be missed: wakes the owner
quattro back CARD "WHAT TO CHANGE"               # owner only: back to whoever did it
quattro note "…"                                 # progress on the thread: wakes nobody
```

They take `--file PATH` or stdin too. `quattro say` is for the boss and the chat: `"@NAME …"` in it, unless the owner writes it, reaches NAME with the next thing that wakes them, about ten minutes later at most.
