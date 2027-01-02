# Task board

Below, "the lead" is whoever answers for the work: in a thread, its owner.

- **Stages:** `todo`, `doing` (needs an assignee), `done`. Work handed in stays in `doing`, with its branch noted in the card, until the lead has looked: `done` tells the boss it is there, and frees what waits for it. `quattro merge` sets it; a card with nothing to merge its assignee can close too.
- **Flags:** `blocked` (say in the card by what) and `needs` (the boss has to decide). `done` clears both.
- **Subtasks** (`--parent P`, one level) move their parent: to `doing` with the first that starts, to `done` with the last.
- **After** (`--after A,B`): cannot be finished before A and B; its assignee may begin earlier. When the last is done, Quattro wakes them unless they are at work on it, or the lead if nobody has the card.
- **Plan:** a thread's owner writes its steps and links in one text, and later sends only new or changed lines. `drop #ID: REASON` takes out a step no longer wanted; what waited for it then waits for what it waited for.
- **Outcome and checkpoints** are lines of a card's text, for people who look at the board: `Outcome: …`, what they have when it is done, in one plain sentence; and, when it takes a while, 2 to 6 lines `- [ ] …`, each something one can see is true. A checkpoint sent again in the same words stays ticked.
- `--to` and `assign` wake NAME.
- Anybody can add a card for something found on the way. What the next reader needs goes into the card. `#card-ID` becomes a link.

```
quattro board [--all]                                  # --all: done ones too
quattro plan [--file PATH]                             # print the plan, or send lines; --help: the form
quattro ask --card ID …                                # the boss's answer is needed for this card
quattro card add "title" [--to NAME] [--body "…"] [--parent P] [--after A,B]
quattro card show ID
quattro card move ID todo|doing|done
quattro tick N [--off] [--add "…"] [--card ID]         # checkpoint N is true now, or not after all; one more
quattro card archive ID… | --before CARD|DAY [--back]   # owner: old closed cards leave map, count and board; --back: return
quattro card flag ID blocked|needs [--off]
quattro card assign ID NAME|"" [--not-tried "…"]
quattro card edit ID [--title "…"] [--body "…"] [--parent P|""]
quattro card link ID --after A,B
quattro card unlink ID --after A
```
