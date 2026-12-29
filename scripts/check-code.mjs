// What no lint covers in the Rust code: how long a file is, what it is about, and which module may
// use which. Tests are not looked at. Exit code 1 when something is found.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const daemon = "crates/quattro/src/";

/** Lines of a file without its tests. A longer one mostly holds several subjects: split it by subject. */
const LONGEST = 800;

/** Files that were longer when the rule came. A number only goes down; at LONGEST the line goes away. */
const LONG = {};

const fileStateDependencies = [
  "crate::api",
  "crate::app",
  "crate::store",
  "crate::scheduler",
  "crate::engine",
  "crate::im",
  "crate::remote",
  "crate::cli",
];

const engineModules = ["agy", "claude", "codex"];

/**
 * Who may not use what, tests aside. `in` is the start of a path under crates/quattro/src, `not` a
 * name as the code writes it. New ones come with the split of the large files.
 */
const BORDERS = [
  {
    in: ["tasks.rs", "tasks/"],
    not: [
      "axum",
      "rusqlite",
      "crate::api",
      "crate::app",
      "crate::cli",
      "crate::engine",
      "crate::scheduler",
      "crate::store",
    ],
    why: "task stages and checkpoint text are independent of storage, requests and scheduling",
  },
  {
    in: ["work.rs", "work/"],
    not: ["axum", "crate::api", "crate::cli"],
    why: "message routing and thread reminders work the same for every client",
  },
  ...engineModules.map((engine) => ({
    in: [`engine/${engine}.rs`, `engine/${engine}/`],
    peers: engineModules.filter((name) => name !== engine),
    why: "engine implementations share the engine interface and do not call one another",
  })),
  {
    in: ["store", "model.rs", "model/"],
    not: ["axum", "crate::api", "crate::app", "crate::scheduler"],
    why: "stored data does not know who asks for it or who runs next",
  },
  {
    in: ["store/schema.rs"],
    not: ["crate::engine", "crate::cli", "crate::work", "crate::remote"],
    why: "opening and upgrading a database must work independently of engines, commands and paired computers",
  },
  {
    in: ["engine.rs", "engine/"],
    not: ["axum", "crate::api", "crate::im", "crate::remote"],
    why: "an engine runs turns, wherever the message came from",
  },
  {
    in: ["app.rs", "app/"],
    not: ["axum", "crate::api", "crate::cli"],
    why: "app actions stay independent of HTTP and CLI layers",
  },
  {
    in: ["changes.rs", "changes/"],
    not: [
      "axum",
      "crate::api",
      "crate::store",
      "crate::scheduler",
      "crate::engine",
      "crate::im",
      "crate::remote",
    ],
    why: "Git inspection reads repositories on disk, not HTTP, storage or turns",
  },
  {
    in: ["cli.rs", "cli/"],
    not: [
      "axum",
      "crate::api",
      "crate::app",
      "crate::store",
      "crate::scheduler",
      "crate::im",
      "crate::remote",
    ],
    // (`crate::engine` is allowed for the names of the engines)
    why: "the command line talks to the daemon over HTTP and builds no daemon state",
  },
  {
    in: ["files.rs", "files/attachments.rs", "files/uploads.rs"],
    not: ["axum", ...fileStateDependencies],
    why: "file and upload storage work on streams and paths, not HTTP routes or daemon state",
  },
  {
    in: ["files/served.rs"],
    not: fileStateDependencies,
    why: "file responses use HTTP types and paths without calling routes or daemon services",
  },
  {
    in: ["api.rs", "api/"],
    not: ["crate::cli", "crate::scheduler"],
    why: "HTTP routes parse requests and call App or services, not CLI commands or the turn scheduler",
  },
];

// A use tree can name a peer directly, through an alias, or inside nested groups.
function* enginePeers(code, peers) {
  const source = code.replace(
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^\\'\n])'|\b(?:br|r)(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"/g,
    (literal) => literal.replace(/[^\n]/g, " "),
  );
  for (const match of source.matchAll(
    /\buse\s+([^;]+);|\b(?:super|engine)\s*::\s*(?=(\w+))/g,
  )) {
    if (match[2]) {
      if (peers.includes(match[2]))
        yield { name: match[2], index: match.index };
      continue;
    }
    const groups = [];
    let path = [];
    for (const token of match[1].matchAll(/\w+|[{},]/g)) {
      const name = token[0];
      if (name === "{") groups.push(path);
      else if (name === "}") path = groups.pop() ?? [];
      else if (name === ",") path = groups.at(-1) ?? [];
      else {
        if (peers.includes(name) && ["super", "engine"].includes(path.at(-1))) {
          yield {
            name,
            index: match.index + match[0].indexOf(match[1]) + token.index,
          };
        }
        path = [...path, name];
      }
    }
  }
}

const problems = [];
const longNow = new Set();
const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "*.rs"],
  { cwd: root },
)
  .toString()
  .split("\n")
  .filter(Boolean);

for (const file of files) {
  let text;
  try {
    text = readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n");
  } catch {
    continue; // deleted, not committed yet
  }
  const code = text.split(
    /^#\[cfg\(test\)\]\n(?:#\[.*\]\n)*(?:pub(?:\(\w+\))? )?mod \w+ \{/m,
  )[0];

  const lines = code.trimEnd().split("\n").length;
  const most = LONG[file] ?? LONGEST;
  if (lines > most)
    problems.push(
      `${file}: ${lines} lines without its tests, at most ${most}: split it by subject`,
    );
  if (file in LONG) {
    longNow.add(file);
    // (a little air, so that not every deleted line asks for a new number)
    if (lines <= LONGEST)
      problems.push(
        `${file}: no longer too long; take it out of LONG in scripts/check-code.mjs`,
      );
    else if (lines < most - 50)
      problems.push(
        `${file}: now ${lines} lines; lower its number in scripts/check-code.mjs`,
      );
  }

  if (!text.startsWith("//!"))
    problems.push(
      `${file}: begin with a \`//!\` line that says what it is about`,
    );

  if (!file.startsWith(daemon)) continue;
  for (const border of BORDERS.filter((b) =>
    b.in.some((p) => file.slice(daemon.length).startsWith(p)),
  )) {
    if (border.peers) {
      for (const { name, index } of enginePeers(code, border.peers)) {
        const line = code.slice(0, index).split("\n").length;
        problems.push(`${file}:${line}: uses ${name}: ${border.why}`);
      }
      continue;
    }
    const used = code.replace(/\/\/.*/g, "");
    // `crate::app`, and `app` in `use crate::{app::App, store}`
    for (const m of used.matchAll(
      /(?<![\w:])(axum|crate::(?:\w+|\{[^;]*\}))/g,
    )) {
      const names = m[1].startsWith("crate::{")
        ? [...m[1].matchAll(/[{,]\s*(\w+)/g)].map((x) => `crate::${x[1]}`)
        : [m[1]];
      const line = used.slice(0, m.index).split("\n").length;
      for (const name of names.filter((n) => border.not.includes(n)))
        problems.push(`${file}:${line}: uses ${name}: ${border.why}`);
    }
  }
}
for (const file of Object.keys(LONG).filter((f) => !longNow.has(f)))
  problems.push(`${file}: is gone; take it out of scripts/check-code.mjs`);

if (problems.length) {
  console.log(problems.join("\n"));
  process.exit(1);
}
