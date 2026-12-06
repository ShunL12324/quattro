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

## HANDING BACK   the card stays `doing` until the lead accepts it
- lead checks before `done`: code to be merged · schema/infra/CI · security · anything risky or user-facing
- no check: docs · research · notes · trivial one-liners → owner reports, lead → `done`
- lead may override per card (write `check: yes|no` in the body)
- needs fixes → lead `@owner` with what to change; the card stays `doing`

## COMMANDS
```
quattro board [--all]                      # open cards; --all includes done
quattro card add "title" [--to NAME] [--body "…"]
quattro card show ID
quattro card move ID todo|doing|done
quattro card flag ID blocked|needs [--off]
quattro card assign ID NAME|""
quattro card edit ID [--title "…"] [--body "…"]
```

## RULES
- start → `move doing`. hand back → commit · branch in body · `@lead`
- body = what someone picking it up needs: goal · constraints · branch · open questions
- cite cards as `#card-ID`
