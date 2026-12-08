# RECRUIT / DISMISS   (lead only)
idle members cost nothing (they run only when `@`'d) but every member adds coordination ⇒ keep the team as small as the work allows

## BRING BACK FIRST
a former member with the right role > a new one: it comes back with its role, setup and memory of the project
```
$ quattro team --former     # dismissed members: role · when · last turn · memory kept?
$ quattro rejoin NAME       # back as it was (refused while an active member has that name)
```

## RECRUIT
```
$ quattro recruit NAME --engine claude|codex|agy --role "one line" [--model ID] [--effort LEVEL] [--instructions "standing rules"]
```
| arg | rule |
|---|---|
| NAME | short, `[a-z][a-z0-9_-]*` = their `@handle` |
| --role | one line: what this member is responsible for |
| --engine | `claude` general coding · careful refactors · review / `codex` focused implementation · debugging / `agy` (Gemini) frontend · browser checks · research |
| --model | a model id from `quattro models ENGINE`; omit → engine default |
| --effort | one of the levels `quattro models ENGINE` lists for that model; omit → model default |
| --instructions | standing rules the member always sees |

then → introduce them + give the first assignment with `@NAME`

## DISMISS
```
$ quattro dismiss NAME
```
only when their work is merged | handed over · reassign their open cards first · they can be brought back later (`quattro rejoin`)
