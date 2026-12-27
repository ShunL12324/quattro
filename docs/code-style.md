# Code style

Only what no tool can check. Everything else is a rule in `Cargo.toml`, `clippy.toml`, `apps/gui` or
`scripts/check-code.mjs`, with its reason beside it, and `node scripts/check.mjs` runs them all.
When something here can be checked by a tool, it moves there.

## Names

- A name says what a thing is for the user of the code, in the words of the app: card, thread, member,
  boss. One thing has one name in the database, the Rust code, the API and the frontend.
- A function that asks is named after its answer (`paused_since`, `is_check`), one that acts after what
  it does (`stop_soon`). No `get_`, no `handle`, `process`, `manager`, `util`.
- Short names in short places: `m` in a closure of one line, a word in a function of thirty.

## A file

- One subject. Its first lines (`//!` in Rust, `//` in TypeScript) say what that is and what is not
  obvious about it. Who has read only them knows whether to go on.
- From the outside in: imports, constants, types, what others call, what only this file needs, tests.
- A decision stands in one place. If a new engine, task state or kind of message would have to be
  added in a second one, make that one list first.

## Comments

- In English, and they say why: the reason, the limit, what happened without it. What the code does
  can be read in the code.
- Words the user sees are quoted as they stand in the app.
- A constant that was measured says how. A workaround names what it works around, so that somebody can
  see when it is no longer needed.
- No history ("now", "no longer", "new"): that is in the commits.

## Errors

- An error that somebody can act on goes up with `?` and says what was being done (`.context("…")`).
  One that nobody waits for is logged with what is lost by it, and `let _ =` is for what may fail
  without any harm.
- Text for the user has a code, so that the app can translate it (`coded.rs`).

## Locks

- A lock is held for one statement or a small block, never while something is sent or awaited.
- A poisoned lock is used all the same: one failed turn does not stop the others.

## Frontend

- Colours, surfaces, radii and shared parts come from the design kit (`design/`). A new one goes in
  there, not as an exception in `apps/gui/src`.
- What follows from other values is worked out while rendering, not kept in step by an effect. State
  that only one screen needs stays in that screen; `lib/store.ts` holds what several share.
- Components and their files are written `LikeThis`, hooks and helpers `likeThis`, and named after what
  they are in the app (`openProjectSettings`), not how they are made.
- What can be clicked is a `button`, `a` or `input`; a tip goes through `tip()`, never `title=`.

## Exceptions to a rule

- They stand at the line, with `reason`, and the reason says why the rule is wrong _here_. "Needed" or
  "too long" is none.

## Tests

- A test's name is a sentence about what the user gets: `a_long_error_output_keeps_both_ends`.
- It fails when the behaviour is wrong, not when the code is rearranged.
