// `pnpm check`: everything that is quick to check about the app, the kit and the contract, all at once.
// (The core: cargo clippy and cargo test.) Prints each check's output whole; fails if any failed.
import { spawn } from "node:child_process";
import { globSync } from "node:fs";

const checks = {
  types: "pnpm -r exec tsc --noEmit",
  eslint: "eslint .",
  stylelint: 'stylelint --allow-empty-input "kit/src/**/*.css"',
  format: "prettier --check .",
  tests: "vitest run",
  scripts: "node --test scripts/release-line.test.mjs scripts/next-line.test.mjs",
};

/** Pages are put together from kit parts; colours, sizes and layout live in the kit alone. */
const styles = globSync("app/src/**/*.css");
if (styles.length) console.log(`✗ styles in app/ belong in kit/: ${styles.join(", ")}`);

const results = await Promise.all(
  Object.entries(checks).map(
    ([name, cmd]) =>
      new Promise((done) => {
        const started = Date.now();
        const child = spawn(cmd, { shell: true, env: { ...process.env, FORCE_COLOR: "1" } });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.on("close", (code) => {
          console.log(`${code === 0 ? "✓" : "✗"} ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
          if (code !== 0) console.log(out.trimEnd() + "\n");
          done(code === 0);
        });
      }),
  ),
);
process.exit(results.every(Boolean) && !styles.length ? 0 : 1);
