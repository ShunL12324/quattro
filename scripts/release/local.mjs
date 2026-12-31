// Builds and publishes a tagged version from our own computers, one step at a time and without GitHub's
// runners. `node scripts/release.mjs X.Y.Z` comes first: it sets the version, tags and pushes.
//
//   node scripts/release/local.mjs STEP X.Y.Z
//
//   windows              build the installer from the tag (on Windows)
//   mac                  build, sign and notarize on the Mac, over ssh; brings the files back. After a
//                        failure run it again: what was compiled is used again
//   add FILE...          take files built or signed elsewhere, also .sig files
//   mac-check            have the Mac check the archive and the dmg that will be uploaded
//   sign                 make the .sig files that are missing, with the existing updater key
//   check                check the .sig files as installed apps do; needs no private key
//   feed                 write latest.json
//   draft --notes FILE   upload everything as a draft release
//   publish [--yes]      compare the draft with the files here and make it public, then `verify`
//   verify               download what users get and check it; ends with VERIFIED
//   clean [--unpublished]  remove the folders these steps made, here and on the Mac
//                        (also what to do when the tag was set anew: files of another commit are refused)
//
// `mac`, `mac-check` and `clean` take --mac-host ADDRESS, for example the Mac's address at home when the
// way ssh takes is slow; the Mac must still show the key known for its usual address.
//
// Names, addresses and key places come from a JSON file outside Git: settings.example.json shows it.
// Its place is $QUATTRO_RELEASE_SETTINGS, or ~/.config/quattro-release/settings.json. `verify`, `add`,
// `check` and `feed` work without it. A version's files are in WORK/X.Y.Z, by default ~/quattro-release.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { release, STEPS } from "./steps.mjs";

const root = path.join(import.meta.dirname, "..", "..");

/** Runs a program to its end. `show`: its output goes to the terminal; else it comes back as text. */
function run(cmd, args, { cwd = root, env = process.env, show = false, shell = false } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    env,
    shell,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", show ? "inherit" : "pipe", show ? "inherit" : "pipe"],
  });
  if (r.error) throw new Error(`${cmd} could not be started: ${r.error.code ?? r.error.message}`);
  if (r.status !== 0) {
    const said = show ? "" : `\n${(r.stderr || r.stdout).trim()}`;
    throw new Error(`${cmd} ended with ${r.status ?? r.signal}${said}`);
  }
  return show ? "" : r.stdout;
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      notes: { type: "string" },
      yes: { type: "boolean" },
      unpublished: { type: "boolean" },
      "mac-host": { type: "string" },
    },
  });
  const [step, version = "", ...files] = positionals;
  if (!STEPS.includes(step) || files.length > 0 !== (step === "add"))
    throw new Error(`usage: node scripts/release/local.mjs ${STEPS.join("|")} X.Y.Z (see the top of the file)`);
  if (process.env.GITHUB_ACTIONS) throw new Error("these steps are for our own computers, not GitHub's runners");
  const file =
    process.env.QUATTRO_RELEASE_SETTINGS ?? path.join(os.homedir(), ".config", "quattro-release", "settings.json");
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  settings.work ??= path.join(os.homedir(), "quattro-release");
  const steps = release({
    root,
    settings,
    version: version.replace(/^v/, ""),
    macHost: values["mac-host"],
    run,
    log: console.log,
  });
  await steps[step]({ ...values, files });
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
