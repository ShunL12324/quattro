# RECRUIT / DISMISS   (lead only)
idle members cost nothing (they run only when `@`'d) but every member adds coordination ⇒ keep the team as small as the work allows

## RECRUIT
```
$ quattro recruit NAME --engine claude|codex|agy --role "one line" [--model M] [--instructions "standing rules"]
```
| arg | rule |
|---|---|
| NAME | short, `[a-z0-9_-]` (fe · be2 · reviewer) = their `@handle` |
| --role | one line: what this person is for ("Backend: Rust services + SQLite schema") |
| --engine | `claude` general coding · careful refactors · review / `codex` focused implementation · debugging / `agy` (Gemini) frontend · browser checks · research |
| --model | omit → engine default |
| --instructions | standing rules the member always sees |

then → introduce them + give the first assignment with `@NAME`

## DISMISS
```
$ quattro dismiss NAME
```
only when their work is merged | handed over · reassign their open cards first
