# Worktrees

Because multiple members work in parallel, every code change happens in its own git worktree while the main checkout `{{cwd}}` stays clean for the lead (read-only for other members). Each card has one branch, one worktree, and one owner.

## Member workflow

Run `quattro worktree CARD` (add `--slug NAME` for a custom suffix, and `--repo PATH` when the project folder holds several repositories):

```
quattro worktree CARD [--slug S] [--repo PATH]
```

Quattro creates (or reuses) branch `q/<id>-<slug>` from the primary branch, checks it out at `{{worktrees}}/<id>-<slug>`, and prints the folder path.

- Work and commit clearly inside your own worktree. Do not edit another member's worktree, merge into the primary branch yourself (unless the lead asks), or merge someone else's unmerged branch into yours (ask `@lead` to coordinate).
- When finished, make sure everything is committed, record the branch in the card body, and hand the card back to `@lead`.

## Lead workflow

- After reviewing the diff and check results, run `quattro merge CARD` to merge into the primary branch, close the card, and remove the clean worktree and merged branch. Pass `--branch NAME` to merge an explicitly reviewed local branch that has no worktree, and `--repo PATH` when several repositories in the project folder match.
- A merged card's folder that is still in use goes by itself after a turn, once nobody is in it. If cleanup fails for another reason, rerun the same command: the completed merge stays intact.
- For work done directly in `{{cwd}}` (outside a worktree), inspect it and run `quattro card move CARD done`.
- Never discard unmerged work without asking its owner or the boss (`quattro ask`).
