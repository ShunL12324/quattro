# Task board

Below, "the lead" is whoever answers for the work: in a thread that is a task, its owner.

- **Stages:** `todo`, `doing` (needs an assignee), `done`. Work handed in stays in `doing`, with its branch noted in the card, until the lead has looked: `done` tells the boss it is there, and starts what waits for it. `quattro merge` sets it too.
- **Flags:** `blocked` (say in the card by what) and `needs` (the boss has to decide). `done` clears both.
- **Subtasks** (`--parent P`, one level) move their parent: to `doing` with the first that starts, to `done` with the last.
- **Waiting** (`--after A,B`): when the last is done, Quattro wakes the assignee, or the lead if there is none.
- `--to` and `assign` wake NAME by themselves.
- Anybody can add a card for something found on the way. What the next reader needs goes into the card, not only the chat. `#card-ID` becomes a link.

```
quattro board [--all]                                  # --all: done ones too
quattro card add "title" [--to NAME] [--body "…"] [--parent P] [--after A,B]
quattro card show ID
quattro card move ID todo|doing|done
quattro card flag ID blocked|needs [--off]
quattro card assign ID NAME|"" [--not-tried "…"]
quattro card edit ID [--title "…"] [--body "…"] [--parent P|""]
quattro card link ID --after A,B
quattro card unlink ID --after A
```
