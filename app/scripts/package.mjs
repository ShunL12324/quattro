// `pnpm --filter @quattro/app package [--target TRIPLE …]`: the installers, in target/[TRIPLE/]release/bundle/.
// The name the boss sees comes from src-tauri/name.json; on a Mac the menu bar and the Dock read it from the bundle.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const { name } = JSON.parse(readFileSync(join(app, "src-tauri/name.json"), "utf8"));
mkdirSync(join(app, "src-tauri/gen"), { recursive: true });
writeFileSync(
  join(app, "src-tauri/gen/name.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleDisplayName</key><string>${name}</string></dict></plist>
`,
);
const shown = { bundle: { macOS: { bundleName: name, infoPlist: "gen/name.plist" } } };
const args = ["build", "--config", "src-tauri/tauri.release.conf.json", "--config", JSON.stringify(shown)];
const cli = join(app, "node_modules/@tauri-apps/cli/tauri.js");
const done = spawnSync(process.execPath, [cli, ...args, ...process.argv.slice(2)], { cwd: app, stdio: "inherit" });
process.exit(done.status ?? 1);
