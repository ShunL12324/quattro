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
pnpm fake                 # a core from fixtures/post.json on 127.0.0.1:47700, token "fake"; also: home, empty, many
pnpm app                  # the app in a browser on :1430; without the shell it connects to the fake core
pnpm kit                  # the kit's showcase on :1431
pnpm check                # app, kit, contract
cargo clippy --all-targets --all-features -- -D warnings && cargo test --all-features
```

- The fake core answers every post by a script. Tests start their own with `serve()` from `@quattro/contract/fake`;
  `drop()` cuts the connections as a restart does.
- A post with 「拆」 or "split" in it is done as three pieces of work: two at once, the third after them.
- `fixtures/post.json` holds the posts of the two 「光」 pages as far as step 2 goes: pieces of work, helpers,
  branches; no decisions. Those pages also show 等你 and options; they come with step 3.

## Finding the core

- Data folder: `~/.quattro-forum`, or `QUATTRO_FORUM_HOME`. Tests always set it.
- `quattro core` runs the core in the foreground and writes `core.json` (type `Core`) there once it listens. The
  port is free to change with every start. A second one for the same folder exits with 0 and leaves the first alone.
- The app starts it, detached, when `core.json` is missing or nobody answers there. It never stops with the app.
- `POST /quit` (boss) ends it. The app does this when `core.json` names another version than its own, then starts
  its own core.
- `POST /stop` (boss) ends it and what its members do: runs are cut short, resting processes put away, in 25
  seconds at most. The next core tells the runs again by itself. The settings do this; the app then starts no core
  before the boss asks for it or opens the app again.
- `GET /about` (boss) answers an `About`: version, data folder, since when it runs.
- After `/quit`, members' processes outlive it. Claude Code sees to that itself; an `agy` is held by a `quattro hold`, a second
  process of the program in `<data folder>/bin`, one for each session that is not at rest.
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
- A moderator can leave the boss one step in `solve.todo`. The boss clears it with `ticked` without waking anyone.
- A boss's comment in a solved post opens it again and clears its `todo`.

## Pieces of work

- A `Work` is a comment of the moderator's on the post itself (`parent` is `null`) with a title and an owner; the two
  have the same id. The comment says what to do. Everything below it is about that piece.
- Its owner alone changes files for it. Helpers look on and answer; they are woken only when named.
- `waiting` until all of `after` are `done`; `doing`; `done` once its owner says so and its branch went in, or it is
  dropped. `review`: its owner is done, but the branch did not go in by itself; it is the moderator's to merge.
- A piece in `review` is `doing` again as soon as something wakes its owner about it (it did not merge, the
  moderator wants a change). Its owner then says `done` once more. A `done` piece stays done: more to do is a
  new piece.
- A post cannot be solved before all its pieces are `done`.
- A small thing needs no pieces: the moderator does it alone in the project's folder, and commits there what it
  changed itself, so that the next merge is not refused over it. It never pushes unless the boss asks. Once a post has
  pieces, files are changed in pieces only.

## Who is woken

| What happened                                    | Who                                                                         |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| The boss posts, or comments on the post itself   | the moderator                                                               |
| The boss answers a comment                       | its author; for the comment that is a piece of work, the piece's owner      |
| Anyone names members with `@name`                | those named; for the boss's comment, they instead of the ones above         |
| A member's comment names nobody                  | nobody                                                                      |
| A piece starts, or the last of its `after` ends  | its owner                                                                   |
| A piece's owner says `done`                      | the moderator, once nobody is at another piece, or if it did not go in      |
| An owner's turn ends, the piece is still `doing` | the moderator, unless a turn or wake-up about that piece is left for anyone |

- Nobody wakes themselves. A name counts when it is a standing member's or one of this post, and not inside code.
  Naming a standing member who is not in the post yet brings them in. `@boss` wakes nobody.
- A turn is about one piece, or about the post itself (`Session.work`). What wakes the same session about another
  piece waits for its next turn.
- An owner whose turn at its piece was stopped or broke off goes on there first: what was written to it about the post
  itself meanwhile comes with that turn.
- After 40 turns in a post without a word from the boss or a piece done, no more start there: sessions with something
  to do are `halted`. The boss's next comment in the post counts anew.

## Branches

- The pieces of a post come together on a branch of the post, `post-N/all`, with a working folder of its own under
  `<data folder>/work/`. It is made from what the project's folder has checked out when the first piece needs it.
- `branch` (owner) makes a git branch from the post's (`into`), with another working folder. Asked again, it changes nothing. The command prints `Branch.folder`.
- `done` is refused with `conflict` while that folder has changes that are not committed, or something that would not go
  along: commits beside the branch, files that git ignores (not those a tool makes again, `core/src/left.rs`), or a
  repository of its own. So is `solve`, for the post's folder. A branch without commits is
  removed, and the piece is `done` at once.
- `done` merges the piece's branch into the post's. If another piece changed the same lines, it is refused with
  `conflict`, which names the files: the owner takes the post's branch into its own and says `done` again.
- `solve` merges the post's branch into the project's, once, before the post is solved: until then the project's folder
  does not change. The merge is worked out beside that folder, which then moves forward to it: what the boss has not
  committed there stays, and if the merge would touch the same files, or the branch is no longer checked out there, it
  is refused with `conflict` and the post stays open.
- A moderator that changes files itself says `place` first. One post at a time gets the project's own folder; while it
  is not solved, others get their post's branch and folder, as if they had pieces. When the work of a post would touch
  files that the one in the project's folder is changing, `solve` is refused, the post stays `doing`, and its moderator
  is woken once the other is solved, or stands still.
- A post that needs what another open one is still making says `wait`: it stays `doing` with a `waits_for`, and its
  moderator is woken once that one is solved. Joined to a third, that one is waited for. Two never wait for each other.
- One merge at a time in a project. After it the folder and the branch are removed. `drop` stops the piece's running turn, commits what was left
  in the folder to the branch, and removes the folder only: nothing written is lost. What git does not take is moved
  to `<data folder>/kept/`, and a comment in the post says so.
- A merge into the project's folder moves the branch it is meant for, or nothing. It stops at a path it changes where something is that is in no commit (changed, deleted, staged, ignored, never added), and at a submodule with work of its own.
- A project that is not a git repository, or has no commit yet: `branch` is refused with `conflict`, and owners work in
  the project's folder. No two pieces then change the same file. There is no second folder for
  another post either: its `place` is refused, and it waits until the first is solved or stands still.

## Posts split off and joined

What makes one project's threads fork without end is that something else comes up and stays where it came up. So:

- **Split off**: every comment can become a post of its own in one step. `origin` says where it was; the comment stays
  where it is, and the app shows the new post below it. Nobody works on it in both places.
- The boss splits off anything, with a sentence of their own or without. A moderator splits off only what the **boss**
  wrote in its post and what is another matter; what members find by themselves they mention, and the boss may split
  it off. So posts never beget posts on their own.
- The new moderator gets, besides the new post: the title, text and state of the one it came from, and the branch of
  comments from the top down to that one. The rest it reads with `quattro read '#12'`.
- The old moderator is not woken. Its next turn begins with one line for each post split off from its own: number,
  title, state, result.
- **Join**: two posts are about the same thing. `into` gets the text of the other as a comment of the same author with
  its number, which wakes its moderator (and opens it, if it was done); the other is `done` with `joined`. Refused
  (`conflict`) while pieces of work there are not done, and into a post that was itself joined. The boss's next
  comment in a joined post opens it again.
- **Replace**: a moderator that solves a post names the solved ones whose result it changed (`replaces`). They stay
  solved and get it as `newer`, without news and without waking anyone. Solved again, a post has none.
- A new moderator's first turn lists the project's posts that are not done, and the 20 last done, a line each: if one is
  about the same thing, it joins its post to that one before it does anything else.
- `#12` in a text is a link to that post.
- `GET /find?project=1&q=words[&section=Issue]`: `FindResult` (`hits`, `more` and `near`). All words must be there, in any order; a title counts more than a
  result, a result more than a text or a comment, newer more than older. `#12` finds that post.
  When nothing has them all, `near` is true and `hits` are the up to 5 posts most like the words, one hit each: they have
  one of the words, or a third of their pieces (pairs of characters in Chinese, else beginnings of words). Rare ones count more.
  `@gem words` finds only what the member gem wrote, `@gem` alone all of it; without a member of that name it is a word.

## Questions, stops, and coming back

- Only a moderator asks, and only what it cannot decide: a wrong guess would cost much, or it is the boss's taste or
  money. It says what it would take. Whatever does not hang on the answer goes on.
- A question about a piece of work hangs below that piece and makes it `asking`; when it is answered, asker and owner are
  both woken.
- A post is `asking` with an open question, else `halted` (see `PostState`), else `doing` or `done`.
- **No post is left lying.** When the last turn in a post ends, it is `doing`, and nothing in it is queued or asked: its
  moderator is woken with "nobody is on this". If that turn leaves it so again, the post is `halted`.
- `stop` ends the running turns; what had woken them stays, and is taken up again by `resume` or the boss's next
  comment. `resume` is also the way to try again after a failure. Both can take one piece alone; it is `stopped`
  meanwhile.
- `news` and `seen_at` are for coming back. The app sends `seen` when a post is on the screen and the window has the
  focus, once on opening, again when something new comes there, and on leaving if something came meanwhile. It keeps the
  `seen_at` it found on opening: members' comments after it are `fresh` until the post is left. `Post.fresh` counts the
  same comments for the home page, from the `seen_at` of now: `seen` makes it 0.
- `done_at` of a post and of a piece, `Branch.paths` and `Session.changed` are for telling what happened meanwhile. Data
  from before version 8 has no names of files: `paths` is empty there while `files` is not, and nothing is guessed.
- `Session.changed` holds what a member committed right in the project's folder. The boss and other posts commit there
  too, so a commit counts only if the folder's reflog has it from while the member ran a command, and that command or
  its answer names it (its message or its hash). A commit that cannot be told apart is left out. Read from Claude
  Code's transcript, the engine of every moderator; the other engines tell nothing.

## Files

- `POST /file?name=…` with the bytes as the body, up to 100 MB; `GET /file/ID?token=…` gives them back. In a text:
  `![name](quattro:file/ID)` or `[name](quattro:file/ID)`.
- A member is told the path of each file in what it reads, and sends one with `quattro say --attach PATH`.
- Files copied in the file manager are not uploaded when pasted: the app inserts their paths.

## WeChat

The boss's phone when they are not at the computer: what waits for them goes there, and they answer there. One WeChat
account for the core, one conversation for all projects. The core speaks to it itself; no member knows of it.

**What goes out.** Three things, each once, and only what came after WeChat was connected:

- a question that is open, with its options as `A`, `B`, … and the moderator's `best` marked;
- a post of the boss's own (`author` is `null`) that was solved, with its `result`; not one that was joined to another;
- a post that is `halted`, with what its `error` means and what to do about it (known by `trouble.json`, as on the pages), not the `error` itself; not when the boss stopped it, nor while it has a `retry_at` or `waits_for`.

- It is worked out from the rows when it goes out, never queued: a question answered meanwhile, or a post the boss has
  looked at since (`seen_at`), is left out. What was sent is remembered, so a new core does not say it again.
- Nothing goes out while an app has `Watch.front` set (the window is on the screen and has the focus), nor in the minute
  after: what the boss looked at by then is seen, the rest goes out. An app whose connection is gone is not in front.
- It waits 5 seconds for more. All that is due is one message, questions first. Each entry begins with the project's name, `#12` and the title.
- WeChat takes about 10 messages after each one of the boss's, for 24 hours. The core sends 9 at most. The last but one
  says so. What does not fit waits and goes out with the boss's next message; `.` is enough for that.
- Pictures and files in a question or a result follow as messages of their own, two at most; the text says how many more there are.

**What comes in.** Only the connected account is listened to. The first that fits:

| The boss writes                            | What happens                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------------- |
| `.`                                        | what waits goes out                                                                     |
| `?` or `？`                                | a short list: what waits for the boss, what is at work, the projects                    |
| `#12`                                      | how that post stands: state, result or question, last word                              |
| `#12 text`, or a message quoted from there | `text` goes into that post                                                              |
| `+ text`                                   | a new post                                                                              |
| `/name`, `/name text`                      | that project is used from now on; with text, a new post there                           |
| anything else, one post waits for the boss | it answers its question, or lets the halted post go on                                  |
| anything else, more than one waits         | nothing yet: the list of them; `#12` then sends the kept text there (10 minutes)        |
| anything else                              | a new post in the project last used from WeChat; before that, where the boss last wrote |

- "Waits" means here: shown on WeChat and still open or halted. What the phone never showed is not answered by accident.
- Text that goes into a post with one open question answers it; a letter in front (`B`, `b：but smaller`) takes that
  option. With several open in that post it is a comment on the post. A letter that is no option is text, and so is an English sentence ("A bit smaller").
- `#12` is the post of that number that was last named in the conversation, else the one in the project last used.
- Every text gets one line back that says where it went: `→ quattro #35, new`. No word on what then happens there.
- A picture or file without text goes where the text less than 2 minutes before it went; else it is kept (10 minutes)
  for the next text. A voice message is its transcript.
- What cannot be carried out is answered with why, and nothing is kept.

**Settings.** Boss only: `GET /wechat` answers a `WeChat`; `POST /wechat` with a `WeChatAct` does too. While the boss connects,
the page asks again every second; the answer carries the QR code.

- `connect` (also when the login ran out), `code` (a number the phone shows), `cancel`, `on`, `off`, `disconnect`.
- `off`: nothing goes out or comes in, the account stays. What the boss writes to it meanwhile is not carried out later.
- The core's own words are in the language that `connect` and `on` name, `zh` or `en`. Members' words go out as written, as plain text.
- The account's key is in the database, like the boss's token; it is in no answer and no log.
- After `/quit` the next core goes on from the same place.

## Standing members

There is no page for them before step 4 (`member`, `leave`, `GET /engines` are for it). The boss asks for one in a post, in their own words, and its moderator runs
`hire … --stay`; it does so only when the boss asked. Helpers for one post it hires as it needs them. A name is one
lowercase word, not taken in the project. All members run on Claude in step 2.

## Members' commands

The session token says who and in which post; the running turn says about which piece of work.

| Command                                                                         | Request                                                                          |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `quattro say [--to COMMENT] -`                                                  | `say`, text from stdin; without `--to` it answers what woke the member           |
| `quattro read`                                                                  | the post and its comments as text; takes over new ones that wait for this member |
| `quattro title "…" [--section …]`                                               | `title` (moderator)                                                              |
| `quattro solve "…" [--todo …] [--title …] [--section …] [--replaces '#N']… [-]` | `solve` (moderator); a text from stdin is said first                             |
| `quattro hire NAME "ROLE" [--stay]`                                             | `hire` (moderator)                                                               |
| `quattro start "TITLE" --to NAME [--with NAME]… [--after WORK]… -`              | `start` (moderator), what to do from stdin; prints the piece's id                |
| `quattro merge WORK`                                                            | `merge` (moderator)                                                              |
| `quattro drop WORK "WHY"`                                                       | `drop` (moderator)                                                               |
| `quattro ask [--work WORK] [--option "…"]… [--best N] -`                        | `ask` (moderator); N counts from 1                                               |
| `quattro withdraw QUESTION`                                                     | `withdraw` (moderator)                                                           |
| `quattro post [--from COMMENT] -`                                               | `post` (moderator), split off from that comment of the boss's; prints `#N`       |
| `quattro join '#N'`                                                             | `join` (moderator): this post into that one                                      |
| `quattro wait '#N'`                                                             | `wait` (moderator): until that post is solved                                    |
| `quattro find WORDS`                                                            | `GET /find` as text                                                              |
| `quattro branch`                                                                | `branch` (owner), for the piece the turn is about; prints the folder             |
| `quattro branch`                                                                | `place` (moderator); prints the folder                                           |
| `quattro done "…"`                                                              | `done` (owner), for the piece the turn is about                                  |

## Kit parts

Props are in `kit/src/*.tsx`. A new part starts as bare HTML, so pages can be built on it the same day.

| File           | Parts                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| `avatar.tsx`   | `Avatar`, `Face`, `Light`, `forms`                                                                           |
| `controls.tsx` | `Button`, `Tool`, `Writer`                                                                                   |
| `frame.tsx`    | `Frame`, `RailGroup`, `RailRow`, `Page`, `Empty`                                                             |
| `home.tsx`     | `Home`, `PostGroup`, `PostRow`                                                                               |
| `work.tsx`     | `Work`, `Beads`, `Step`, `Change`, `Stage`                                                                   |
| `away.tsx`     | `Away`, `AwayItem`                                                                                           |
| `post.tsx`     | `PostLayout`, `PostHead`, `Prose`, `Mention`, `Tree`, `Said`, `SideSection`, `Usage`, `UsageTotal`, `Person` |

- Parts hold no text of their own: every word is a prop, from `app/src/text.ts`.
- Pages set no `style` or `className` and bring no CSS (`pnpm check` refuses it). If a page needs something, it is a
  part or a prop.
- From row to light: a session `working` → `work`; a post `done` → its moderator `done`; everything else `rest`. In the
  home list, `doing` with nobody working is `rest`. The boss is always `done`.
- Dark and light: `setTheme` puts `data-theme` on the document, `tokens.css` holds both sets. A new colour is a token in
  both. After a change of the shader: `node kit/scripts/stills.mjs`.
- An address is `/<project id>/<post n>#c<comment id>`; `Said` gets `id="c<comment id>"`.
- `Work.state` is the kit's `Stage`, one to one. A piece's owner lights `work` while working on that piece, `done` when it is
  done, else `rest`.

### The post page with pieces of work

- In the order of ids: each piece is a `Work`; other comments on the post itself that follow each other share one `Tree`.
- An open `Work` holds a `Tree` whose only root is the comment the piece is, and a reply `Writer` that answers that
  comment. A folded one renders none of it.
- When a post is opened, a piece is folded, unless the address points into it, or it is the only one not done, or it is
  not done and the boss wrote in it. After that only a click or a jump changes it; nothing folds by itself.
- `line`: the `result` if there is one; for `waiting`, the titles it waits for; else `last`.
- Beside the post: the people, then a `Step` for each piece, one `Change` with the sum over all branches, and what it
  used. The last three are left out when there is nothing to show.
- Above the post, `Away`: what came between the `seen_at` found on opening and the one the core then set (what comes
  later, the boss sees come). It is there only when something is new, by the rule for `fresh`. First what waits for the
  boss, also from before; then what was done, with the names of the files (in the project once the post is
  solved); then how many replies. Folding it is the boss's; left and opened again, the post does not show it again.
- Beside the post, `Usage`: `input` and `output` together, for the post and for each member. `cached` is the most by
  far and the cheapest, so it is told apart from the sum. No share of a plan: nothing here knows it.
- `PostHead` gets no `title` while the text begins with it (the core calls a new post by its first line).

### The pages with questions and other posts

- Home: 等你 (`asking`, `halted`), 进行中 (doing), 有新的 (solved with `news` or `fresh` above 0; the newest 5 at first), 已解决 (remaining solved posts).
  A post is in the first one that fits. A doing row shows only the count of new comments. Other rows also mark the avatar for `news` or `fresh`.
  A doing row shows the members at work and the titles of their current pieces from `working_on`.
  A `halted` row says why: what its `error` means and what to do about it if there is one (the post shows the `error` itself on a click), else that it stopped and goes on when the boss writes. A `doing` row with a `retry_at` says
  that the service cannot be reached (`error`) and when the next try is; so does the post, with a button that tries now.
  A `doing` row with a `waits_for` says which post must be done first; so does the post,
  with a button that opens that one.
- The rail counts, for each project, what waits for the boss; no number when nothing does. Posts at work are not counted.
- Searching replaces the lists by `Hit` lines while there are words in the field.
- Below a comment that is an open question: `Ask`. Its writer answers it; an option is one click, without a second one.
- Every comment has 回复 and 另开一帖. The second opens the same writer with another placeholder; it may be sent empty.
- `PostLink` parts: below a comment, what was split off from it; under the post's text, where it came from or what it was
  joined to; beside the post, all of them. Below the `result` of a post with a `newer`: that one. Its row on the home
  page and its `Hit` say so too.
- The menu of a post: stop or go on, join to another post (which one: the search, in the same menu).
- A notification of the computer when a post turns `asking`, `halted` or `done` and the window has no focus. A click goes
  there.
