// `pnpm check`: typecheck, lint (TS/React/a11y/borders/cycles + `.mjs` scripts), Stylelint,
// Prettier, i18n, dead-code check (Knip) and unit tests, all in parallel.
// `pnpm check --quick` (or `pnpm check:quick`): skips only the slow type-checked ESLint pass and
// whole-program Knip scan so per-task feedback stays fast.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const guiRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(guiRoot, "..", "..");
const eslintBin = join(guiRoot, "node_modules", "eslint", "bin", "eslint.js");
const quick = process.argv.includes("--quick");

const checks = [
  { name: "types", cmd: "tsc --noEmit", cwd: guiRoot },
  quick
    ? {
        name: "eslint (quick)",
        cmd: "eslint . --pass-on-unpruned-suppressions",
        cwd: guiRoot,
        env: { QUATTRO_LINT_FAST: "1" },
      }
    : { name: "eslint", cmd: "eslint .", cwd: guiRoot },
  {
    name: "eslint scripts/",
    args: [
      eslintBin,
      "--config",
      "apps/gui/eslint.scripts.config.mjs",
      "--suppressions-location",
      "apps/gui/eslint-scripts-suppressions.json",
      "scripts",
      "ux",
    ],
    cwd: repoRoot,
  },
  { name: "stylelint", cmd: 'stylelint "src/**/*.css"', cwd: guiRoot },
  {
    name: "stylelint design/",
    cmd: 'stylelint --config stylelint.design.config.mjs "../../design/css/*.css"',
    cwd: guiRoot,
  },
  { name: "format", cmd: "prettier --check .", cwd: guiRoot },
  { name: "i18n", cmd: "node scripts/check-i18n.mjs", cwd: guiRoot },
  ...(quick ? [] : [{ name: "dead code", cmd: "node scripts/check-knip.mjs", cwd: guiRoot }]),
  { name: "test", cmd: "vitest run", cwd: guiRoot },
];

const results = await Promise.all(
  checks.map(
    ({ name, cmd, args, cwd, env }) =>
      new Promise((done) => {
        const started = Date.now();
        const mergedEnv = { ...process.env, FORCE_COLOR: "1", ...env };
        const child = args
          ? spawn(process.execPath, args, { cwd, env: mergedEnv })
          : spawn(cmd, { shell: true, cwd, env: mergedEnv });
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
