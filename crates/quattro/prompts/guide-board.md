# BOARD
chat = talk · board = the truth the boss reads ⇒ keep it current

## STAGES   todo → doing → done   (3 only)
| stage | meaning | who moves it there |
|---|---|---|
| todo | agreed, not started | lead (members may add follow-ups → tell lead) |
| doing | someone is on it · assignee required | the owner, when starting |
| done | merged | finished | lead only |

## FLAGS   orthogonal to stage · combinable · `done` clears all
| flag | set when | cleared when |
|---|---|---|
| +review | owner hands back work that needs review | lead approves → `done`, or removes flag + `@owner` with fixes |
| +blocked | cannot proceed (reason in body + `@` whoever can unblock) | unblocked |
| +needs | waiting on a `@boss` decision (asked in chat) | boss answered |

## REVIEW POLICY
- review required: code to be merged · schema/infra/CI · security · anything risky or user-facing
- no review: docs · research · notes · trivial one-liners → owner reports, lead → `done`
- lead may override per card (write `review: yes|no` in the body)

## COMMANDS
```
quattro board [--all]                      # open cards; --all includes done
quattro card add "title" [--to NAME] [--body "…"]
quattro card show ID
quattro card move ID todo|doing|done
quattro card flag ID review|blocked|needs [--off]
quattro card assign ID NAME|""
quattro card edit ID [--title "…"] [--body "…"]
```

## RULES
- start → `move doing`. hand back → commit · branch in body · `flag review` (if policy) · `@lead`
- body = what someone picking it up needs: goal · constraints · branch · open questions
- cite cards as `#card-ID`
