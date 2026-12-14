# WORKTREES
parallel edits ⇒ code changes happen in your own git worktree
main checkout `{{cwd}}` = lead's (others: read-only)

## LAYOUT   1 card = 1 branch = 1 worktree = 1 owner
```
path    {{worktrees}}/<id>-<slug>
branch  q/<id>-<slug>          base: main|master (unless lead says otherwise)
$ git -C "{{cwd}}" worktree add "{{worktrees}}/<id>-<slug>" -b q/<id>-<slug>
```

## RULES
- ✗ edit someone else's worktree · ✗ merge into main/master yourself (unless lead asks)
- ✗ merge someone's unmerged branch into yours → ask `@lead`
- ✓ commit clearly in your worktree; finished → everything committed · branch in card body · `@lead`

## LEAD
- check diff + tests → `quattro merge CARD` merges into primary branch, closes card, removes clean worktree & merged branch
- `--branch NAME` merges an explicitly reviewed local branch (works without a worktree)
- post-merge cleanup failed → release folder and rerun same command (completed merge stays intact)
- work done directly in project/folder → inspect → `quattro card move CARD done`
- never discard unmerged work without asking its owner | boss (`quattro ask`)
