# Task board

Chat is for discussion; the board is the live source of truth the boss reads, so keep it current.

## Stages and flags

Cards move through three stages: `todo` (agreed, not started), `doing` (active, or handed back awaiting the lead; requires an assignee), and `done` (merged or finished).

- Move your card to `doing` when you start. When you finish, commit your work, note the branch in the card body, and hand it back (`quattro card assign ID lead [--not-tried "…"]`; Quattro adds commits, files and the checks it knows) while leaving it in `doing` — Quattro restricts `done` to the lead, the boss, and `quattro merge` so nothing closes before review.
- Members may add follow-up cards in `todo` and let `@lead` know.
- Two optional flags sit beside the stage and clear automatically on `done`: `+blocked` (cannot proceed; record the reason in the body and `@` whoever can unblock it) and `+needs` (waiting on a boss decision via `quattro ask`).

## Subtasks and dependencies

- Subtasks (`--parent P`, one level deep) each represent one unit with their own assignee. Parent cards are never moved manually: starting any subtask moves the parent to `doing`, and finishing all subtasks moves it to `done` and notifies the lead.
- Dependencies (`--after A,B`, no cycles) block `doing` until every listed card is `done`. When the last dependency finishes, Quattro automatically wakes the assignee (or the lead if unassigned). If you are woken by `#card-A is done … you can start #card-B`, treat that as the go-ahead to start `#card-B` or tell `@lead` why you cannot.
- Creating a ready card with `--to NAME` automatically posts the card number and wakes `NAME`, so no separate `quattro say` is needed.

## Handing back and review

- Before closing a card, the lead reviews changes that carry risk: code to merge, schema/infra/CI, security, or user-facing changes. For implementation cards, check the diff and fast check results (plus one before/after comparison for UI changes); real-app E2E belongs on the tester's acceptance card.
- Docs, research, notes, and trivial one-liners need no formal review: the owner reports and the lead marks `done`.
- A card body may override the default with `check: yes` or `check: no`. If fixes are needed, the lead mentions `@owner` with what to change and leaves the card in `doing`.

## Commands

```
quattro board [--all]                                                   # open cards and subtasks (--all includes done)
quattro card add "title" [--to NAME] [--body "…"] [--parent P] [--after A,B]
quattro card show ID                                                    # card body, parent/subtasks, waits
quattro card move ID todo|doing|done
quattro card flag ID blocked|needs [--off]
quattro card assign ID NAME|""
quattro card edit ID [--title "…"] [--body "…"] [--parent P|""]
quattro card link ID --after A,B                                        # wait on A,B
quattro card unlink ID --after A                                        # stop waiting on A
```

Cite cards as `#card-ID` so chat turns them into clickable references. If missing context surfaces during work, update the card body as well as chat.
