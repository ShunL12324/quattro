// The guard of the design system (part of `pnpm check`): Stylelint over the app's sheets and design/css, and what
// only all files together show (css-dead.mjs). What was wrong when a check came in stands in css-baseline.json,
// by file: it may go and may not come back or grow. A new fault fails; a fault that is gone fails as well until
// `node scripts/check-css.mjs --prune` has taken it out. There is no way to add one: mend the sheet, or if the
// design has no value for it, ask for the value.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import stylelint from "stylelint";

import { diffCounts, pruneCounts } from "./baseline.mjs";
import { classUse, deadClasses, deadTokens, retiredInCode, textsOf } from "./css-dead.mjs";
import { RETIRED } from "./design-names.mjs";

const gui = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(gui, "..", "..");
const baselinePath = join(gui, "css-baseline.json");
const slashed = (path) => path.replace(/\\/g, "/");
const named = (path) => slashed(path).slice(slashed(repo).length + 1);

const MOTION = "apps/gui/src/design/motion.ts";

/** The rules whose old faults are in the baseline. Any other rule has none. */
const BASELINED = /^quattro\/(design-tokens|surface-roles)$/;

async function lint() {
  const runs = await Promise.all([
    stylelint.lint({
      configFile: join(gui, "stylelint.config.mjs"),
      files: [`${slashed(gui)}/src/**/*.css`],
      cwd: gui,
    }),
    stylelint.lint({
      configFile: join(gui, "stylelint.design.config.mjs"),
      files: [`${slashed(repo)}/design/css/*.css`],
      cwd: gui,
    }),
  ]);
  const old = [];
  const hard = [];
  for (const { results } of runs)
    for (const result of results) {
      const file = named(result.source);
      for (const w of result.warnings) {
        const text = w.text.replace(/ \(quattro\/[\w-]+\)$/, "");
        const [fault, use] = text.split(": use ");
        if (BASELINED.test(w.rule)) old.push({ file, fault, use, line: w.line });
        else hard.push(`  ${file}:${w.line}  ${w.text}`);
      }
      for (const p of result.parseErrors) hard.push(`  ${file}  ${p.text ?? p.stringify?.() ?? "cannot be read"}`);
      for (const w of result.invalidOptionWarnings) hard.push(`  ${file}  ${w.text}`);
    }
  return { old, hard };
}

const walk = (dir, pattern) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => pattern.test(f))
    .map((f) => join(dir, f));
const load = (path) => readFileSync(path, "utf8");

function scan() {
  const src = walk(join(gui, "src"), /\.tsx?$/)
    .filter((f) => !/\.test\.tsx?$|\.d\.ts$/.test(f))
    .map((f) => ({ file: named(f), texts: textsOf(load(f), f) }));
  // motion.ts names the motion tokens without the dashes, in two types: `"step"` is --step
  const motion = src.find((s) => s.file === MOTION);
  for (const [type] of load(join(repo, MOTION)).matchAll(/^export type (Duration|Easing) = .*$/gm))
    for (const [, name] of type.matchAll(/"(\w+)"/g)) motion.texts.push({ text: `--${name}` });
  // what the app takes of design/js, see src/main.tsx
  const design = join(repo, "design");
  const drawn = [...walk(join(design, "js", "lib"), /\.js$/), join(design, "js", "icon-motion.js")];
  const handbook = walk(join(design, "js"), /\.js$/);
  const page = [{ text: load(join(gui, "index.html")) }];

  const kit = [...load(join(design, "css", "kit.css")).matchAll(/@import\s+"\.\/([\w-]+\.css)"/g)].map((m) => m[1]);
  const sheets = walk(join(design, "css"), /\.css$/).map((f) => ({ file: named(f), css: load(f) }));
  const tokens = sheets.find((s) => s.file.endsWith("/tokens.css"));
  const inApp = sheets.filter((s) => s !== tokens && kit.includes(s.file.split("/").at(-1)));
  const app = walk(join(gui, "src"), /\.css$/).map((f) => ({ file: named(f), css: load(f) }));

  const appTexts = [...src.map((s) => s.texts), ...drawn.map((f) => textsOf(load(f), f)), page];
  const handbookTexts = handbook.map((f) => textsOf(load(f), f));
  return [
    ...deadClasses([...inApp, ...app], classUse(appTexts.flat())),
    ...deadTokens(
      tokens.file,
      tokens.css,
      [...sheets.filter((s) => s !== tokens), ...app].map((s) => s.css),
      [...appTexts, ...handbookTexts],
    ),
    ...src.flatMap((s) => retiredInCode(s.file, s.texts)),
  ];
}

/** `[{ file, fault }]` as `{ file: { fault: count } }`, in order of the alphabet. */
export function counted(faults) {
  const counts = {};
  for (const { file, fault } of [...faults].sort((a, b) =>
    a.file === b.file ? (a.fault < b.fault ? -1 : 1) : a.file < b.file ? -1 : 1,
  )) {
    counts[file] ??= {};
    counts[file][fault] = (counts[file][fault] ?? 0) + 1;
  }
  return counts;
}

/** Lines to read for a difference of counts: where each fault stands, as far as that is known, and what to use. */
function told(diff, faults) {
  return Object.entries(diff).flatMap(([file, entries]) =>
    Object.entries(entries).map(([fault, count]) => {
      const at = faults.filter((f) => f.file === file && f.fault === fault);
      const lines = at.map((f) => f.line).filter(Boolean);
      const use = at[0]?.use ?? RETIRED.get(/^--[\w-]+/.exec(fault)?.[0] ?? "");
      const where = lines.length ? `:${lines.join(",")}` : "";
      return `  ${file}${where}  ${fault}${use ? `: use ${use}` : ""}${count > 1 ? `  (${count}×)` : ""}`;
    }),
  );
}

/** Everything wrong now: `faults` can stand in the baseline, `hard` cannot. */
export async function look() {
  const { old, hard } = await lint();
  return { faults: [...old, ...scan()], hard };
}

async function main() {
  const { faults, hard } = await look();
  const current = counted(faults);
  let baseline = existsSync(baselinePath) ? JSON.parse(load(baselinePath)) : {};

  if (process.argv.includes("--prune")) {
    baseline = pruneCounts(current, baseline);
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + "\n", "utf8");
  }
  const { added, stale } = diffCounts(current, baseline);
  const out = [];
  if (hard.length) out.push(`Stylelint (${hard.length}):`, ...hard);
  const fresh = told(added, faults);
  if (fresh.length)
    out.push(
      `Not from the design system (${fresh.length}; lines name every place of that fault in the file):`,
      ...fresh,
    );
  const gone = told(stale, []);
  if (gone.length)
    out.push(
      `Mended, but still in css-baseline.json (${gone.length}): run \`node scripts/check-css.mjs --prune\` in apps/gui`,
      ...gone,
    );
  if (out.length) {
    process.stderr.write(out.join("\n") + "\n");
    process.exitCode = 1;
  } else {
    const left = Object.values(baseline).flatMap((f) => Object.values(f));
    process.stdout.write(`${left.reduce((a, b) => a + b, 0)} old faults left in css-baseline.json\n`);
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase())
  await main();
