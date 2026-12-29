// Whether the app knows every event, state and engine the background program names, and no other. Both
// write them down themselves (Rust and TypeScript), so each compiles without the other's new one. Reads
// the source of both; exit code 1 when they differ.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(import.meta.dirname, "..");
const RUST = "crates/quattro/src/";
const APP = "apps/gui/src/lib/api/";

/** The part of a source that `pattern` holds in its first group: without it nothing can be compared. */
function part(text, pattern, what) {
  const found = text.match(pattern);
  if (!found) throw new Error(`${what} is not written as scripts/check-words.mjs reads it`);
  return found[1];
}
const all = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);

/** The words of an enum made with `words!` (crates/quattro/src/words.rs). */
const rustWords = (name) => (text) =>
  all(part(text, new RegExp(`\\n    pub enum ${name} \\{([\\s\\S]*?)\\n    \\}`), name), /= "([^"]*)"/g);

/** The kinds of `Event` as serde writes them. */
function rustEvents(text) {
  const body = part(
    text,
    /#\[serde\(tag = "kind", rename_all = "snake_case"\)\]\npub enum Event (\{[\s\S]*?\n)\}/,
    "Event",
  );
  return [...body.matchAll(/(?:rename = "(\w+)"\)\]\n)?^ {4}([A-Z]\w*)/gm)].map(
    ([, renamed, name]) => renamed ?? name.replace(/(?!^)[A-Z]/g, "_$&").toLowerCase(),
  );
}

const rustEngines = (text) =>
  all(part(text, /pub fn name\(self\)([\s\S]*?)\n {4}\}/, "Engine::name"), /=> "([^"]*)"/g);

/** What stands after `export type NAME =`, up to the next line that is not indented. */
const appType = (text, name) =>
  part(text, new RegExp(`export type ${name} =([\\s\\S]*?)(?=\\n\\S|\\s*$(?![\\s\\S]))`), name);
const appWords = (name) => (text) => all(appType(text, name), /"([^"]*)"/g);

/** `notSent`: what the app rightly does not know, and why. */
const LISTS = [
  {
    what: "event",
    rust: ["model/event.rs", rustEvents],
    app: ["events.ts", (text) => all(appType(text, "DaemonEvent"), /\bkind: "([^"]*)"/g)],
    notSent: { relay: "only for the background program of a paired computer" },
  },
  {
    what: "thread state",
    rust: ["model.rs", rustWords("ThreadState")],
    app: ["conversations.ts", appWords("ThreadState")],
  },
  {
    what: "card status",
    rust: ["tasks.rs", rustWords("CardStatus")],
    app: ["conversations.ts", appWords("CardStatus")],
  },
  {
    what: "message kind",
    rust: ["model.rs", rustWords("MessageKind")],
    app: [
      "conversations.ts",
      (text) =>
        all(part(text, /export interface Message \{[\s\S]*?\n {2}kind: ([^;]*);/, "Message.kind"), /"([^"]*)"/g),
    ],
    notSent: { note: "for members only (store/messages.rs)" },
  },
  {
    // (the type: `FACTS`, the app's list, does not compile without each of them)
    what: "engine",
    rust: ["engine/kind.rs", rustEngines],
    app: ["daemon.ts", appWords("Engine")],
  },
];

const readFile = (file) => readFileSync(path.join(root, file), "utf8");

/** What only one side knows, a line each. `read`: the text of a file of the repository. */
export function differences(read = readFile) {
  const words = ([file, find], folder) => {
    const text = read(folder + file).replaceAll("\r\n", "\n");
    const found = find(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""));
    if (!found.length) throw new Error(`${folder}${file}: found none of the words scripts/check-words.mjs looks for`);
    return found;
  };
  return LISTS.flatMap(({ what, rust, app, notSent = {} }) => {
    const sent = words(rust, RUST);
    const known = words(app, APP);
    return [
      ...sent
        .filter((w) => !known.includes(w) && !(w in notSent))
        .map((w) => `${what} "${w}" (${RUST}${rust[0]}) is missing in ${APP}${app[0]}`),
      ...known
        .filter((w) => !sent.includes(w))
        .map((w) => `${what} "${w}" (${APP}${app[0]}) is missing in ${RUST}${rust[0]}`),
      ...Object.keys(notSent)
        .filter((w) => known.includes(w) || !sent.includes(w))
        .map((w) => `${what} "${w}": take it out of \`notSent\` in scripts/check-words.mjs`),
    ];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = differences();
  if (found.length) {
    console.log(found.join("\n"));
    process.exit(1);
  }
}
