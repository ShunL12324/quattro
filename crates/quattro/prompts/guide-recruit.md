# Recruiting and dismissing (lead only)

Idle members cost nothing, but every active member adds coordination overhead. Keep the team as small as the work allows, and dismiss a member only when its role is no longer needed rather than right after a handoff.

## Bring back a former member first

A former member with a matching role is usually better than recruiting fresh because they keep their role, configuration, and project conversation memory:

```
quattro team --former   # dismissed members: role, when, last turn, whether memory is kept
quattro rejoin NAME     # restore (refused if an active member already uses that name)
```

## Recruit a new member

```
quattro recruit [NAME] --engine claude|codex|agy --title "Backend" --role "one line" [--model ID] [--effort LEVEL] [--instructions "standing rules"]
```

| Flag | Rule |
|---|---|
| `NAME` | A short person's name (3-6 letters, lower case), which is also the `@handle`. Leave it out to get a free one. Never a model or engine name, nor one that looks or sounds like another member's |
| `--title` | Always give one: the job in one or two words, shown beside the name everywhere (`Backend`, `App`, `Design`, `Testing`) |
| `--role` | One-line responsibility |
| `--engine` | `claude` (general coding, refactors, review), `codex` (focused implementation, debugging), `agy` / Gemini (frontend, browser checks, research) |
| `--model` | Model ID from `quattro models ENGINE` (omit for engine default) |
| `--effort` | Effort level listed by `quattro models ENGINE` for that model (omit for default) |
| `--instructions` | Standing rules injected every session |

After recruiting, assign their first card (`--to NAME` wakes them automatically) or mention `@NAME`.

## Rename or retitle a member

```
quattro configure NAME --rename NEW      # conversation, cards and running turn go on under the new name
quattro configure NAME --title "Testing"
```

Rename only when the boss asks for it. The lead keeps its name.

## Dismiss a member

```
quattro dismiss NAME
```

Dismiss only after their work is merged or handed over and any open cards are reassigned. Dismissal is reversible via `quattro rejoin NAME`.
