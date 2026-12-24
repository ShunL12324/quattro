import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { collect, LIST, list, nameOf, PLATFORMS, refusal, REPO, root, tagOf } from "./next-line.mjs";
import { refusal as stableRefusal } from "./release-line.mjs";

const read = (file) => readFileSync(join(root, file), "utf8");

test("only master is released as Quattro Next, and never as a 0.1.x or an older one", () => {
  assert.equal(refusal({ branch: "master", version: "0.5.1", now: "0.5.0" }), null);
  assert.equal(refusal({ branch: "master", version: "0.10.0", now: "0.9.3" }), null);
  for (const no of [
    { branch: "stable", version: "0.5.1" },
    { branch: "q/1-x", version: "0.5.1" },
    { branch: "master", version: "0.1.80" },
    { branch: "master", version: "0.5" },
    { branch: "master", version: "0.5.1", behind: 1 },
    { branch: "master", version: "0.4.9", now: "0.5.0" },
  ])
    assert.ok(refusal(no), JSON.stringify(no));
  // no version is right for both lines
  for (const version of ["0.1.80", "0.5.1"])
    assert.ok(refusal({ branch: "master", version }) || stableRefusal({ branch: "stable", version }));
});

test("the app before it never sees a release of Next", () => {
  const yml = read(".github/workflows/next.yml");
  assert.doesNotMatch(yml, /--latest(?!=false)|latest\.json/);
  assert.match(yml, /"\$GITHUB_REF" = refs\/heads\/master/);
  assert.match(yml, /git merge-base --is-ancestor HEAD origin\/master/);
  // every release it makes or publishes is a pre-release
  for (const line of yml.split("\n").filter((l) => /gh release (create|edit)/.test(l)))
    assert.match(line, /--prerelease/);
  // the apps hear of it last
  assert.ok(yml.indexOf("--draft=false") < yml.indexOf(`upload next `));
  assert.ok(!tagOf("0.5.1").startsWith("v"));
  assert.notEqual(LIST, "latest.json");
});

test("Next reads its own list, is installed apart, and says one name", () => {
  const conf = JSON.parse(read("app/src-tauri/tauri.conf.json"));
  assert.deepEqual(conf.plugins.updater.endpoints, [`https://github.com/${REPO}/releases/download/next/${LIST}`]);
  // these three say where the app and its data are: they stay, whatever it is called
  assert.deepEqual(
    [conf.productName, conf.mainBinaryName, conf.identifier],
    ["Quattro Next", "quattro-next", "app.quattro.forum"],
  );
  // (the installer finds the name by this very text)
  assert.match(read("app/src-tauri/name.json"), /"name": "Quattro( Next)?"/);
});

test("a build becomes files and a list with addresses that fit them", () => {
  const dir = mkdtempSync(join(tmpdir(), "quattro-next-line-"));
  try {
    const made = [
      ["x86_64-pc-windows-msvc", "nsis", "Quattro Next_0.5.1_x64-setup.exe"],
      ["x86_64-pc-windows-msvc", "nsis", "Quattro Next_0.5.1_x64-setup.exe.sig"],
      ["x86_64-pc-windows-msvc", "nsis", "Quattro Next_0.5.0_x64-setup.exe"],
      ["aarch64-apple-darwin", "dmg", "Quattro Next_0.5.1_aarch64.dmg"],
      ["aarch64-apple-darwin", "macos", "Quattro Next.app.tar.gz"],
      ["aarch64-apple-darwin", "macos", "Quattro Next.app.tar.gz.sig"],
    ];
    for (const [triple, folder, file] of made) {
      mkdirSync(join(dir, triple, folder), { recursive: true });
      writeFileSync(join(dir, triple, folder, file), `${file}\n`);
    }
    const out = join(dir, "out");
    const files = Object.values(PLATFORMS).flatMap((p) => collect(p.triple, "0.5.1", out, join(dir, p.triple)));
    assert.equal(files.length, 5);
    assert.ok(
      files.every((f) => /^[\w.-]+$/.test(f)),
      "GitHub changes other names",
    );
    const said = list("0.5.1", out);
    assert.deepEqual(Object.keys(said.platforms), ["windows-x86_64", "darwin-aarch64"]);
    for (const { url, signature } of Object.values(said.platforms)) {
      assert.ok(files.includes(url.split("/").at(-1)), url);
      assert.ok(url.includes(`/${tagOf("0.5.1")}/`) && signature.endsWith(".sig"), signature);
    }
    assert.throws(() => collect("x86_64-pc-windows-msvc", "0.5.2", out, join(dir, "x86_64-pc-windows-msvc")));
    assert.equal(nameOf("1.0.0", "a"), "quattro-next_1.0.0_a");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
