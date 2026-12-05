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
- finished → everything committed · branch in card body · `flag review` per board policy · `@lead`

## LEAD
- review: diff + tests → merge in the main checkout
- after merge: `git worktree remove <path>` · `git branch -d <branch>`
- never discard unmerged work without asking its owner | the boss (lead: `quattro ask`)
