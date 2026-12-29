import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { differences } from "./check-words.mjs";

const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** What differs in the source as it is: `node scripts/check-words.mjs` says that, not these tests. */
const already = differences();

/** The new differences when `from` stood as `to` in one file of the real source. */
function changed(file, from, to) {
  assert.ok(source(file).includes(from), `${file} has no ${from}`);
  const found = differences((f) => (f === file ? source(f).replace(from, to) : source(f)));
  return found.filter((line) => !already.includes(line));
}

const EVENT = "crates/quattro/src/model/event.rs";
const MODEL = "crates/quattro/src/model.rs";
const TASKS = "crates/quattro/src/tasks.rs";
const ENGINE = "crates/quattro/src/engine/kind.rs";
const EVENTS = "apps/gui/src/lib/api/events.ts";
const TALKS = "apps/gui/src/lib/api/conversations.ts";
const DAEMON = "apps/gui/src/lib/api/daemon.ts";

test("what only the background program has is found", () => {
  for (const [file, from, to, what] of [
    [EVENT, "    Draining {", "    BigNews,\n    Draining {", 'event "big_news"'],
    [EVENT, "    Draining {", '    #[serde(rename = "odd")]\n    BigNews(i64),\n    Draining {', 'event "odd"'],
    [MODEL, '        Idle = "idle",', '        Idle = "idle",\n        Lost = "lost",', 'thread state "lost"'],
    [MODEL, '        Chat = "chat",', '        Chat = "chat",\n        Poll = "poll",', 'message kind "poll"'],
    [TASKS, '        Todo = "todo",', '        Todo = "todo",\n        Parked = "parked",', 'card status "parked"'],
    [ENGINE, 'Self::Agy => "agy",', 'Self::Agy => "agy",\n            Self::Neo => "neo",', 'engine "neo"'],
  ]) {
    const found = changed(file, from, to);
    assert.equal(found.length, 1, found.join("\n"));
    assert.ok(found[0].startsWith(`${what} (${file}) is missing in apps/gui/`), found[0]);
  }
});

test("what only the app has is found", () => {
  for (const [file, from, to, what] of [
    [EVENTS, '  | { kind: "draining"', '  | { kind: "big_news" }\n  | { kind: "draining"', 'event "big_news"'],
    [TALKS, 'ThreadState = "idle"', 'ThreadState = "lost" | "idle"', 'thread state "lost"'],
    [TALKS, 'kind: "chat" | "system"', 'kind: "poll" | "chat" | "system"', 'message kind "poll"'],
    [TALKS, 'CardStatus = "todo"', 'CardStatus = "parked" | "todo"', 'card status "parked"'],
    [DAEMON, 'Engine = "claude"', 'Engine = "neo" | "claude"', 'engine "neo"'],
  ]) {
    const found = changed(file, from, to);
    assert.equal(found.length, 1, found.join("\n"));
    assert.ok(found[0].startsWith(`${what} (${file}) is missing in crates/`), found[0]);
  }
});

test("an exception that is none any more, and a list that cannot be read, are said", () => {
  const known = changed(EVENTS, '  | { kind: "draining"', '  | { kind: "relay" }\n  | { kind: "draining"');
  assert.deepEqual(known, ['event "relay": take it out of `notSent` in scripts/check-words.mjs']);
  assert.throws(() => changed(MODEL, "pub enum ThreadState", "pub enum StateOfThread"), /ThreadState/);
});
