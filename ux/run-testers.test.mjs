import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runTester } from "./run-testers.mjs";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-ux-runner-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      // Removing the directory immediately also proves the parent closed the log fd on Windows.
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test("reports success and closes the parent log fd on exit 0", () =>
  withTempDir(async (dir) => {
    const out = path.join(dir, "t01.md");
    const logFile = path.join(dir, "t01.log");
    const res = await runTester({
      command: process.execPath,
      args: ["-e", 'console.log("report body")'],
      cwd: dir,
      out,
      logFile,
      header: "t01 · persona",
      timeoutMs: 10_000,
    });
    assert.equal(res.ok, true);
    assert.equal(res.code, 0);
    assert.equal(res.timedOut, false);
    assert.match(fs.readFileSync(out, "utf8"), /<!-- t01 · persona · exit 0 -->\n\nreport body/);
  }));

test("reports failure on non-zero exit", () =>
  withTempDir(async (dir) => {
    const out = path.join(dir, "t02.md");
    const logFile = path.join(dir, "t02.log");
    const res = await runTester({
      command: process.execPath,
      args: ["-e", "process.exit(3)"],
      cwd: dir,
      out,
      logFile,
      header: "t02 · persona",
      timeoutMs: 10_000,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 3);
    assert.match(fs.readFileSync(out, "utf8"), /exit 3/);
  }));

test("records timeouts explicitly and marks the run failed", () =>
  withTempDir(async (dir) => {
    const out = path.join(dir, "t03.md");
    const logFile = path.join(dir, "t03.log");
    const res = await runTester({
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 30000)"],
      cwd: dir,
      out,
      logFile,
      header: "t03 · persona",
      timeoutMs: 250,
    });
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, true);
    assert.match(fs.readFileSync(out, "utf8"), /timed out/);
  }));

test("handles spawn error without leaking the log fd", () =>
  withTempDir(async (dir) => {
    const out = path.join(dir, "t04.md");
    const logFile = path.join(dir, "t04.log");
    const res = await runTester({
      command: path.join(dir, "missing-executable-xyz"),
      args: [],
      cwd: dir,
      out,
      logFile,
      header: "t04 · persona",
      timeoutMs: 10_000,
    });
    assert.equal(res.ok, false);
    assert.match(fs.readFileSync(out, "utf8"), /spawn error/);
  }));
