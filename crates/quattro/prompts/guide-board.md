# BOARD
chat = talk · board = truth the boss reads ⇒ keep it current

## STAGES   todo → doing → done (3 only)
| stage | meaning | who moves it |
|---|---|---|
| todo | agreed, not started | lead (members may add follow-ups → tell lead) |
| doing | active, or handed back awaiting lead · assignee required | owner on start |
| done | merged / finished | lead only |

## FLAGS   orthogonal to stage · combinable · `done` clears all
| flag | set when | cleared when |
|---|---|---|
| +blocked | cannot proceed (reason in body + `@` unblocker) | unblocked |
| +needs | waiting on boss decision (`quattro ask`) | boss answered |

## SUBTASKS & DEPENDENCIES
- subtask (`--parent P`, 1 level): 1 unit, own assignee. parent never moved manually: any subtask started → `doing`, all done → `done` (lead notified)
- `--after A,B`: waits on A & B (no loops); blocks `doing` until done; last dependency done → wakes assignee (or lead if unassigned)
- ready card with `--to NAME` auto-posts card # and wakes NAME (waits if blocked by `--after`); no separate `say` needed

## HANDING BACK   stays `doing` until lead accepts
- lead checks before `done`: code to merge · schema/infra/CI · security · risky/user-facing
- implementation card → review diff + fast check results (UI: 1 before/after comparison); real-app E2E = tester's acceptance card
- no check: docs · research · notes · trivial one-liners → owner reports, lead → `done`
- override per card: `check: yes|no` in body · needs fixes → lead `@owner` with changes; stays `doing`

## COMMANDS
```
quattro board [--all]  # open cards & subtasks (--all includes done)
quattro card add "title" [--to NAME] [--body "…"] [--parent P] [--after A,B]
quattro card show ID  # card, parent/subtasks, waits
quattro card move ID todo|doing|done
quattro card flag ID blocked|needs [--off]
quattro card assign ID NAME|""
quattro card edit ID [--title "…"] [--body "…"] [--parent P|""]
quattro card link ID --after A,B  # wait on A,B
quattro card unlink ID --after A  # stop waiting on A
```

## RULES
- start → `move doing` · hand back → commit · branch in body · `@lead`
- woken by `#card-A is done … you can start #card-B` = go for `#B`: start it or tell `@lead` why not
- body = self-contained brief: goal · done when (verification) · inputs (paths, branch, lib links) · out of scope · open questions; edit body (not only chat) if missing info surfaces
- split only independent parts; coupled work → 1 card · two open cards never edit the same files → `--after`
- cite cards as `#card-ID`
