import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { stopChildren } from "./heavy.mjs";
import { measure } from "./requests.mjs";

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("stopChildren terminates live sleeper processes and ignores already-exited ones", () => {
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const dead = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  assert.ok(sleeper.pid);
  stopChildren([sleeper, dead, null]);
  assert.equal(isAlive(sleeper.pid), false, "sleeper should be terminated");
});

test("measure handles async spawn errors cleanly without hanging or leaking temp home", async () => {
  const before = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("quattro-requests-")));
  await assert.rejects(() => measure(path.join(os.tmpdir(), "missing-quattro-binary-xyz")), /failed to start/);
  const after = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("quattro-requests-") && !before.has(n));
  assert.deepEqual(after, [], "temp dir should be removed after spawn error");
});

test("measure preserves synchronous spawn TypeError instead of masking it in finally", async () => {
  const before = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("quattro-requests-")));
  await assert.rejects(() => measure(12345), (err) => {
    assert.match(err.message, /string|ERR_INVALID_ARG_TYPE/i);
    assert.doesNotMatch(err.message, /reading 'kill'/);
    return true;
  });
  const after = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("quattro-requests-") && !before.has(n));
  assert.deepEqual(after, [], "temp dir should be removed after synchronous spawn error");
});
