// `pnpm check`: typecheck, lint and format check, all at once. Each check's output is printed whole
// when it ends; the exit code is non-zero if any check failed.
import { spawn } from "node:child_process";

const checks = {
  types: "tsc --noEmit",
  eslint: "eslint .",
  stylelint: 'stylelint "src/**/*.css"',
  "stylelint design/": 'stylelint --config stylelint.design.config.mjs "../../design/css/*.css"',
  format: "prettier --check .",
  i18n: "node scripts/check-i18n.mjs",
  test: "vitest run",
};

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
          const secs = ((Date.now() - started) / 1000).toFixed(1);
          process.stdout.write(`${code === 0 ? "✓" : "✗"} ${name} (${secs}s)\n`);
          if (code !== 0 && out.trim()) process.stdout.write(out.trimEnd() + "\n\n");
          done(code === 0);
        });
      }),
  ),
);
process.exit(results.every(Boolean) ? 0 : 1);
