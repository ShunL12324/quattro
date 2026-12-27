import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { LOCAL_STATE } from "../apps/gui/scripts/browser.mjs";
import { browserConfig, daemonEnv, detached, killTree, withPidCleanup } from "./env.mjs";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-ux-env-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("daemonEnv strips inherited QUATTRO_* variables and sets only the isolated home", () => {
  const env = daemonEnv("/tmp/ux-home", {
    PATH: "/usr/bin",
    QUATTRO_HOME: "/real/home",
    QUATTRO_URL: "http://127.0.0.1:47821",
    QUATTRO_TOKEN: "secret",
    QUATTRO_GROUP: "2",
    QUATTRO_MEMBER: "pip",
    QUATTRO_OWNER: "/real/home",
  });
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.QUATTRO_HOME, "/tmp/ux-home");
  for (const k of ["QUATTRO_URL", "QUATTRO_TOKEN", "QUATTRO_GROUP", "QUATTRO_MEMBER", "QUATTRO_OWNER"])
    assert.equal(k in env, false, `${k} must not leak into ux tester daemon`);
});

test("browserConfig prepares Windows Local State profile and uses channel instead of hardcoded path", () =>
  withTempDir((dir) => {
    const cfg = browserConfig(dir, { channel: "msedge" });
    assert.equal(cfg.browser.isolated, false);
    assert.equal(cfg.browser.launchOptions.channel, "msedge");
    assert.equal("executablePath" in cfg.browser.launchOptions, false);
    const localState = JSON.parse(fs.readFileSync(path.join(cfg.browser.userDataDir, "Local State"), "utf8"));
    assert.deepEqual(localState, LOCAL_STATE);
    const written = JSON.parse(fs.readFileSync(path.join(dir, ".playwright", "cli.config.json"), "utf8"));
    assert.deepEqual(written, cfg);
  }));

test("withPidCleanup stops all detached children and detached closes its log fd on partial failure", () =>
  withTempDir(async (dir) => {
    const pids = [];
    await assert.rejects(
      () =>
        withPidCleanup(async (track) => {
          pids.push(
            track(detached(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {}, path.join(dir, "a.log"))),
          );
          pids.push(
            track(detached(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {}, path.join(dir, "b.log"))),
          );
          throw new Error("simulated health failure");
        }, killTree),
      /simulated health failure/,
    );
    assert.equal(pids.length, 2);
    for (const pid of pids) {
      assert.equal(isAlive(pid), false, `pid ${pid} should have been terminated on failure`);
    }
    // Removing both log files immediately also proves the parent closed the fds on Windows.
    fs.unlinkSync(path.join(dir, "a.log"));
    fs.unlinkSync(path.join(dir, "b.log"));
  }));
