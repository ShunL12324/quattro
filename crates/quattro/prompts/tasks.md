
## Threads are the tasks

In this project every thread is one task: it has a goal, one owner who answers for it, a state and a result. Cards in a thread are its steps. The rules here come before anything above, or in a guide, that says otherwise.

- In a thread, bring things to its owner: where other rules say `@lead`, read the owner. The project's lead sits at the front desk, in the main chat, and does not follow your work.

- What wakes somebody is a change in the work, and you say it with its own command:

```
quattro done "WHAT CHANGED" [--not-tried "…"] [--card N]                 # your step is finished: wakes the owner
quattro question [@NAME] "…" [--card N]                                 # you cannot go on well without an answer: wakes the owner, or NAME
quattro answer MESSAGE "…"                                              # answers question #MESSAGE: wakes who asked
quattro problem "WHAT, WHY, WHAT YOU SUGGEST" [--card N]                # you are stuck, or the goal will be missed: wakes the owner
quattro back CARD "WHAT TO CHANGE"                                      # owner only: the step goes back to whoever did it
quattro note "…"                                                        # progress, one line: shown on the thread, wakes nobody
```

- Text comes from the words, `--file PATH` or stdin, as with `quattro say`.
- `quattro say` is for the boss and for the chat. When a member who is not the owner writes `@NAME` in it, that does not wake NAME at once: it reaches NAME with the next thing that does, about ten minutes later at most. For work, use the commands above.
- The boss is always heard at once, and always gets an answer in chat.
- Say `done` once, when the step is really finished. Quattro adds the facts by itself: commits, files, what is not committed, which checks ran on exactly these files with `quattro heavy`. You only add what you did not try. The owner looks at it, then closes the step or sends it back.
