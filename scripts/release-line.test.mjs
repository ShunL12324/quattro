import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { refusal } from "./release-line.mjs";

test("only 0.1.x from stable, up to date, is released", () => {
  assert.equal(refusal({ branch: "stable", version: "0.1.79" }), null);
  for (const no of [
    { branch: "master", version: "0.1.79" },
    { branch: "q/1-x", version: "0.1.79" },
    { branch: "HEAD", version: "0.1.79" },
    { branch: "stable", version: "0.2.0" },
    { branch: "stable", version: "0.1.79-next.1" },
    { branch: "stable", version: "0.1.79", behind: 2 },
  ])
    assert.ok(refusal(no), JSON.stringify(no));
});

test("the workflow holds the same line on its own", () => {
  const yml = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(yml, /test "\$GITHUB_REF" = refs\/heads\/stable/);
  assert.match(yml, /git merge-base --is-ancestor HEAD origin\/stable/);
  assert.match(yml, /0\.1\.\*\) ;;/);
  // the one step that makes a release the app updates to comes after that check
  assert.ok(yml.indexOf("Only the stable line is released") < yml.indexOf("--latest"));
});
