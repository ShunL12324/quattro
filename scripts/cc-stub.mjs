// A C compiler that makes empty files. Clippy never links, so the macOS code can be checked on
// Windows without Apple's compiler; only the C parts of dependencies ask for one (scripts/check.mjs).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const args = process.argv.slice(2);
if (args.includes("-E")) console.log("clang");
if (args.includes("--version") || args.includes("-v")) console.log("clang version 20.0.0");
const out = args.includes("-o") ? args[args.indexOf("-o") + 1] : args.find((a) => a.endsWith(".a"));
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, "");
}
