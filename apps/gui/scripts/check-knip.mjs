// `pnpm check:dead` (part of `pnpm check:full`): runs Knip to catch unused files, dependencies,
// exports and exported types, enforced through a shrink-only baseline (`knip-baseline.json`).
// Any new unused item fails; any baselined item that has been cleared also fails until removed
// (`node scripts/check-knip.mjs --prune`), so the baseline can only shrink.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = join(root, "knip-baseline.json");

export function flattenKnipReport(report) {
  const keys = [];
  for (const file of report.files ?? []) {
    keys.push(`file:${typeof file === "string" ? file : file.name}`);
  }
  for (const issue of report.issues ?? []) {
    const file = issue.file;
    for (const f of issue.files ?? []) keys.push(`file:${typeof f === "string" ? f : f.name}`);
    for (const d of issue.dependencies ?? []) keys.push(`dep:${file}:${d.name}`);
    for (const d of issue.devDependencies ?? []) keys.push(`devDep:${file}:${d.name}`);
    for (const d of issue.unlisted ?? []) keys.push(`unlisted:${file}:${d.name}`);
    for (const u of issue.unresolved ?? []) keys.push(`unresolved:${file}:${u.name}`);
    for (const b of issue.binaries ?? []) keys.push(`binary:${file}:${b.name}`);
    for (const e of issue.exports ?? []) keys.push(`export:${file}:${e.name}`);
    for (const t of issue.types ?? []) keys.push(`type:${file}:${t.name}`);
    for (const e of issue.enumMembers ? Object.entries(issue.enumMembers) : []) {
      for (const m of e[1]) keys.push(`enumMember:${file}:${e[0]}.${m.name}`);
    }
    for (const d of issue.duplicates ?? []) {
      keys.push(`duplicate:${file}:${d.map((x) => x.name).join(",")}`);
    }
  }
  return [...new Set(keys)].sort();
}

export function diffBaseline(current, baseline) {
  const baseSet = new Set(baseline);
  const curSet = new Set(current);
  return {
    added: current.filter((k) => !baseSet.has(k)),
    stale: baseline.filter((k) => !curSet.has(k)),
  };
}

function runKnip() {
  const cli = join(root, "node_modules", "knip", "bin", "knip.js");
  const res = spawnSync(process.execPath, [cli, "--reporter", "json"], {
    cwd: root,
    encoding: "utf8",
  });
  if (res.error) throw res.error;
  const text = (res.stdout ?? "").trim();
  if (!text) {
    throw new Error(`knip produced no JSON output (exit ${res.status}):\n${res.stderr ?? ""}`);
  }
  return JSON.parse(text);
}

function main() {
  const args = new Set(process.argv.slice(2));
  const current = flattenKnipReport(runKnip());

  if (args.has("--update")) {
    writeFileSync(baselinePath, JSON.stringify(current, null, 2) + "\n", "utf8");
    process.stdout.write(`Wrote ${current.length} entries to knip-baseline.json\n`);
    return;
  }

  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : [];
  const { added, stale } = diffBaseline(current, baseline);

  if (args.has("--prune")) {
    const pruned = baseline.filter((k) => current.includes(k));
    writeFileSync(baselinePath, JSON.stringify(pruned, null, 2) + "\n", "utf8");
    process.stdout.write(`Pruned ${stale.length} cleared entries (${pruned.length} remaining)\n`);
    if (added.length === 0) return;
  }

  if (added.length > 0) {
    process.stderr.write(`New unused code/dependencies found by knip (${added.length}):\n`);
    for (const k of added) process.stderr.write(`  + ${k}\n`);
  }
  if (stale.length > 0) {
    process.stderr.write(
      `Cleared entries still listed in knip-baseline.json (${stale.length}) — run \`node scripts/check-knip.mjs --prune\`:\n`,
    );
    for (const k of stale) process.stderr.write(`  - ${k}\n`);
  }
  if (added.length > 0 || stale.length > 0) process.exit(1);
}

if (
  process.argv[1] &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase()
) {
  main();
}
