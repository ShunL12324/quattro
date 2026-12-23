# Quattro Next: interface notes

The core keeps everything; the app, the command line and later WeChat are its clients. The types and what
each field means are in [`core/src/contract.rs`](../core/src/contract.rs); `contract.ts` is generated from it
(`pnpm contract`) and never edited. This page is what the types cannot say.

## Who owns what

| Folder                                       | Owner  |                                                                        |
| -------------------------------------------- | ------ | ---------------------------------------------------------------------- |
| `contract/`, `core/src/contract.rs`          | opus   | types, fixtures, fake core, this page                                  |
| `core/`                                      | kai    | binary `quattro`: the background process and the members' commands     |
| `app/src-tauri/`, `app/src/` except `pages/` | mira   | shell, `store.ts`, `connection.ts`, `route.ts`, `drafts.ts`, `text.ts` |
| `app/src/pages/`                             | kite   | `Home.tsx`, `Post.tsx`, Markdown                                       |
| `kit/`                                       | stella | parts, styles, showcase                                                |

Need a change in somebody else's folder: ask its owner in one message. A change to the contract or to the props
of a kit part goes through opus.

`crates/`, `apps/` and `design/` are the app before Next: lift from them, never change them.

## Working side by side

```
pnpm install
pnpm fake                 # a core from fixtures/post.json on 127.0.0.1:47700, token "fake"; also: home, empty
pnpm app                  # the app in a browser on :1430; without the shell it connects to the fake core
pnpm kit                  # the kit's showcase on :1431
pnpm check                # app, kit, contract
cargo clippy --all-targets --all-features -- -D warnings && cargo test --all-features
```

- The fake core answers every post by a script. Tests start their own with `serve()` from `@quattro/contract/fake`;
  `drop()` cuts the connections as a restart does.
- `fixtures/post.json` holds the posts of the two 「光」 pages, as far as step 1 goes: one tree of comments, no
  pieces of work, no decisions. Those pages show 等你, options, beads and changes; they come with steps 2 and 3.

## Finding the core

- Data folder: `~/.quattro-forum`, or `QUATTRO_FORUM_HOME`. Tests always set it.
- `quattro core` runs the core in the foreground and writes `core.json` (type `Core`) there once it listens. The
  port is free to change with every start. A second one for the same folder exits with 0 and leaves the first alone.
- The app starts it, detached, when `core.json` is missing or nobody answers there. It never stops with the app.
- `POST /quit` (boss) ends it. The app does this when `core.json` names another version than its own, then starts
  its own core.
- `GET /health` (with `Authorization: Bearer <token>`) returns `200` with an empty body without touching the
  database; the shell uses it to check whether a core is alive.
- Members find the core through `QUATTRO_FORUM_URL` and `QUATTRO_FORUM_SESSION` (their token), set for their
  session only. No variable of the old app (`QUATTRO_URL`, `QUATTRO_TOKEN`, …) is read or passed on.

## Reading

- `GET /sync`: a `Watch` as its query; a field that is `null` is left out. `GET /live?token=…`: a WebSocket; the client
  sends a `Watch`, the core answers with a `Push` at once and after every change. A client sends a new `Watch`
  when it opens another post.
- All else carries `Authorization: Bearer <token>`. The core allows any origin: the token is what protects it.
- A `Sync` covers the lists and, if `post` is set, that post. Its `rev` is then the client's `since`, and the
  `post_since` of that post. The client keeps one `post_since` per post, so a post opened again only fetches
  what changed.
- `reset`: drop every row and every `post_since`, then take these.
- What the core works out (`state`, `last`, `working`) is in the row, and the row's `rev` moves with it. The app
  never works these out itself.
- `Now` lines are the member's own words. Without one, the app says that the member is working.
- Order: posts by `active_at`, newest first; comments by `id` under their `parent`.

## Writing

- `POST /do` with a `Request`. The client makes the `key` (a UUID), and sends the same request again until it is
  answered. The app shows a pending row at once and drops it when a row with that `key` arrives.
- No answer: keep it and send again when connected. `Refused`: show why, keep the text, offer to send again.
- Only a `Did` is remembered for its key. A refused request sent again is carried out anew.
- A boss's comment in a solved post opens it again.

## Members' commands in step 1

The session token says who and in which post.

| Command                           | Request                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `quattro say [--to COMMENT] -`    | `say`, text from stdin; without `--to` it answers what woke the member           |
| `quattro read`                    | the post and its comments as text; takes over new ones that wait for this member |
| `quattro title "…" [--section …]` | `title` (moderator)                                                              |
| `quattro solve "…" [--title …] [--section …] [-]` | `solve` (moderator); the text, from stdin, is said first         |

## Kit parts

Props are in `kit/src/*.tsx`. The bodies there now are bare HTML, so pages can be built and tested today.

| File           | Parts                                                                                 |
| -------------- | ------------------------------------------------------------------------------------- |
| `avatar.tsx`   | `Avatar`, `Face`, `Light`, `forms`                                                    |
| `controls.tsx` | `Button`, `Tool`, `Writer`                                                            |
| `frame.tsx`    | `Frame`, `RailGroup`, `RailRow`, `Page`, `Empty`                                      |
| `home.tsx`     | `Home`, `PostGroup`, `PostRow`                                                        |
| `post.tsx`     | `PostLayout`, `PostHead`, `Prose`, `Mention`, `Tree`, `Said`, `SideSection`, `Person` |

- Parts hold no text of their own: every word is a prop, from `app/src/text.ts`.
- Pages set no `style` or `className` and bring no CSS (`pnpm check` refuses it). If a page needs something, it is a
  part or a prop.
- From row to light: a session `working` → `work`; a post `done` → its moderator `done`; everything else `rest`. In the
  home list, `doing` with nobody working is `rest`. The boss is always `done`.
- An address is `/<project id>/<post n>#c<comment id>`; `Said` gets `id="c<comment id>"`.
