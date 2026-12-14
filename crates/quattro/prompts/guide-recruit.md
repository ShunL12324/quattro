# RECRUIT / DISMISS   (lead only)
idle members cost nothing, but each adds coordination ⇒ keep the team as small as the work allows

## BRING BACK FIRST
former member with matching role > new one (keeps role, setup, project memory)
```
$ quattro team --former     # dismissed members: role · when · last turn · memory kept?
$ quattro rejoin NAME       # restore (refused if an active member has that name)
```

## RECRUIT
```
$ quattro recruit NAME --engine claude|codex|agy --role "one line" [--model ID] [--effort LEVEL] [--instructions "standing rules"]
```
| arg | rule |
|---|---|
| NAME | short `[a-z][a-z0-9_-]*` (`@handle`) |
| --role | one line: responsibility |
| --engine | `claude` general coding · refactors · review / `codex` focused implementation · debugging / `agy` (Gemini) frontend · browser checks · research |
| --model | model id from `quattro models ENGINE` (omit → engine default) |
| --effort | level listed by `quattro models ENGINE` for that model (omit → default) |
| --instructions | standing rules injected every session |

then → assign first card (`--to NAME` wakes them) or `@NAME`

## DISMISS
```
$ quattro dismiss NAME
```
only once work is merged | handed over · reassign open cards first · reversible via `quattro rejoin`
