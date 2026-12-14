# BOARD
chat = talk · board = the truth the boss reads ⇒ keep it current

## STAGES   todo → doing → done   (3 only)
| stage | meaning | who moves it there |
|---|---|---|
| todo | agreed, not started | lead (members may add follow-ups → tell lead) |
| doing | someone is on it, or handed back and waiting for the lead · assignee required | the owner, when starting |
| done | merged | finished | lead only |

## FLAGS   orthogonal to stage · combinable · `done` clears all
| flag | set when | cleared when |
|---|---|---|
| +blocked | cannot proceed (reason in body + `@` whoever can unblock) | unblocked |
| +needs | waiting on a boss decision (`quattro ask`) | boss answered |

## SUBTASKS & DEPENDENCIES
- subtask: a card under a parent card (`--parent P`), one level only. each subtask = 1 unit, own assignee
- a parent is never moved by hand: any subtask started → `doing`, all done → `done` (the lead is told to check)
- `--after A,B` = this card waits on #A and #B (no loops). while one is unfinished it shows `waits on #card-A` and cannot move to `doing`
- the last card it waits on goes `done` → its assignee is woken ("you can start"); no assignee → the lead
- creating a ready card with `--to NAME` posts the title and assigned card number and wakes NAME. With unfinished dependencies the handoff waits until the card is ready. No separate `say` is needed.
- `quattro board` lists subtasks under their parent; `quattro card show ID` lists parent, subtasks, what it waits on and what waits on it

## HANDING BACK   the card stays `doing` until the lead accepts it
- lead checks before `done`: code to be merged · schema/infra/CI · security · anything risky or user-facing
- implementation card → review the diff and the fast automatic check results (UI: one before/after screenshot comparison); reserve real-app testing for the dedicated tester's final acceptance card
- no check: docs · research · notes · trivial one-liners → owner reports, lead → `done`
- lead may override per card (write `check: yes|no` in the body)
- needs fixes → lead `@owner` with what to change; the card stays `doing`

## COMMANDS
```
quattro board [--all]                      # open cards; --all includes done
quattro card add "title" [--to NAME] [--body "…"] [--parent P] [--after A,B]
quattro card show ID
quattro card move ID todo|doing|done
quattro card flag ID blocked|needs [--off]
quattro card assign ID NAME|""
quattro card edit ID [--title "…"] [--body "…"] [--parent P|""]
quattro card link ID --after A,B           # ID waits on A and B from now on
quattro card unlink ID --after A           # ID no longer waits on A
```

## RULES
- start → `move doing`. hand back → commit · branch in body · `@lead`
- woken by "#card-A is done … you can start #card-B" = the go for #B: start it, or tell the lead why not
- body = a brief one person can finish alone from: goal · done when (how it is verified) · inputs (paths, branch, lib links) · out of scope · open questions. info found missing later → edit the body, not only the chat
- split only into independent parts; coupled work → one card. two open cards never change the same files → order them with `--after`
- cite cards as `#card-ID`
