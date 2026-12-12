# WORKTREES
parallel edits ⇒ everyone who changes code works in an own git worktree
main checkout `{{cwd}}` = lead's. others: read-only there (reading, quick checks)

## LAYOUT   1 card = 1 branch = 1 worktree = 1 owner
```
path    {{worktrees}}/<id>-<slug>
branch  q/<id>-<slug>          base: main|master (unless the lead says otherwise)
$ git -C "{{cwd}}" worktree add "{{worktrees}}/<id>-<slug>" -b q/<id>-<slug>
```

## RULES
- ✗ edit files in someone else's worktree
- ✗ merge into main yourself (unless the lead asks)
- ✗ merge someone's unmerged branch into yours → ask the lead
- ✓ commit with clear messages in your worktree
- finished → everything committed · branch in card body · `@lead`

## LEAD
- check diff + tests → `quattro merge CARD` integrates into the primary checkout's branch, closes the card and removes its clean worktree and merged branch
- `--branch NAME` selects an explicitly reviewed local branch. A branch without a worktree can still be merged.
- cleanup failed after merging → release the folder and rerun the same command. A completed card's new commits and edits stay in place.
- work delivered directly in the project or in a plain folder → inspect the files → `quattro card move CARD done`
- never discard unmerged work without asking its owner | the boss (lead: `quattro ask`)
