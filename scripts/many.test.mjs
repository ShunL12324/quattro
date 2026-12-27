import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { manyPassed } from "./many.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const manyPath = path.join(here, "many.mjs");

test("verdict fails when any item is lost, failed, or left open", () => {
  assert.equal(manyPassed({ lost: 0, failed: 0, leftOpen: 0 }), true);
  assert.equal(manyPassed({ lost: 1, failed: 0, leftOpen: 0 }), false);
  assert.equal(manyPassed({ lost: 0, failed: 1, leftOpen: 0 }), false);
  assert.equal(manyPassed({ lost: 0, failed: 0, leftOpen: 1 }), false);
});

test("exits non-zero quickly and cleans up temp dir when daemon exits early", () => {
  const before = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("quattro-many-")));
  // Passing node as the daemon binary makes `node daemon --port ...` exit immediately with code 1.
  const res = spawnSync(process.execPath, [manyPath, process.execPath], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /daemon exited before ready/);
  const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("quattro-many-") && !before.has(f));
  assert.deepEqual(after, [], `leaked temp dirs: ${after.join(", ")}`);
});
