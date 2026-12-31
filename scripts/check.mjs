// Every check of the repository, in one command; CI runs the same (.github/workflows/ci.yml).
//
//   node scripts/check.mjs                 everything: before a hand-in
//   node scripts/check.mjs --quick         while working: without what is slow (Rust tests, macOS code)
//   node scripts/check.mjs --only rust     one part: rust, frontend or repo
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const root = path.join(import.meta.dirname, "..");
const { values: opts } = parseArgs({
  options: {
    quick: { type: "boolean" },
    only: { type: "string" },
  },
});
const parts = ["repo", "rust", "frontend"];
if (opts.only && !parts.includes(opts.only)) {
  console.error(`--only takes ${parts.join(", ")}`);
  process.exit(2);
}

// tauri-build stops without the folder of the built frontend
mkdirSync(path.join(root, "apps/gui/dist"), { recursive: true });

/** Runs a command to its end; its output comes back whole. */
function run(cmd, { cwd = root, env = {} } = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, {
      cwd,
      shell: true,
      env: { ...process.env, ...env },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => done({ ok: code === 0, out, err }));
  });
}

const clippy = "cargo clippy --workspace --all-targets";
const colour = process.stdout.isTTY || process.env.CI ? { CARGO_TERM_COLOR: "always", FORCE_COLOR: "1" } : {};

const MAC = "aarch64-apple-darwin";
/** macOS code checked on another system: clippy does not link, so Apple's compiler is not needed. */
const mac = {
  RUSTC_WRAPPER: "", // sccache asks the C compiler who it is
  CARGO_TARGET_DIR: path.join(root, "target/mac"), // its own, or it waits for the other clippy
  CC_aarch64_apple_darwin: `node ${path.join(root, "scripts/cc-stub.mjs")}`,
  AR_aarch64_apple_darwin: `node ${path.join(root, "scripts/cc-stub.mjs")}`,
};

const gui = path.join(root, "apps/gui");
const quick = [
  ["repo", "code", "node scripts/check-code.mjs"],
  ["repo", "words", "node scripts/check-words.mjs"],
  ["repo", "scripts", 'node --test "scripts/*.test.mjs" "scripts/release/*.test.mjs" "ux/*.test.mjs"'],
  ["repo", "format", "cargo fmt --all --check"],
  ["rust", "clippy", `${clippy} -- -D warnings`],
  ["frontend", "frontend", opts.quick ? "pnpm check --quick" : "pnpm check", { cwd: gui }],
];
// After the others: beside a whole build the frontend's tests run out of time.
const slow = [["rust", "tests", "cargo test --workspace"]];
// (CI has a Mac of its own)
if (process.platform !== "darwin" && !process.env.CI)
  slow.push(["rust", "clippy macOS", `${clippy} --target ${MAC} -- -D warnings`, { env: mac }]);

const started = Date.now();
let ok = await together(quick);
if (!opts.quick) ok = (await together(slow)) && ok;
console.log(`${ok ? "All passed" : "Not passed"} (${seconds(started)})`);
process.exit(ok ? 0 : 1);

/** Runs checks at the same time; true when all passed. What a failed one said is printed whole. */
async function together(checks) {
  const passed = await Promise.all(
    checks
      .filter(([part]) => !opts.only || part === opts.only)
      .map(async ([, name, cmd, { cwd, env } = {}]) => {
        const from = Date.now();
        const r = await run(cmd, { cwd, env: { ...colour, ...env } });
        console.log(`${r.ok ? "✓" : "✗"} ${name} (${seconds(from)})`);
        if (!r.ok) console.log(`  ${cmd}\n${(r.err + r.out).trimEnd()}\n`);
        return r.ok;
      }),
  );
  return passed.every(Boolean);
}

function seconds(from) {
  return `${((Date.now() - from) / 1000).toFixed(1)}s`;
}
