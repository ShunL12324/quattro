// @vitest-environment node
import fs from "node:fs";
import os from "node:os";

import { describe, expect, it } from "vitest";

import { daemonEnv, removeHome, startDaemon, windowsCleanupCommand } from "./daemon.mjs";

describe("layout/daemon.mjs", () => {
  it("excludes PowerShell's own $PID in windowsCleanupCommand", () => {
    const cmd = windowsCleanupCommand("quattro-layout-abc123");
    expect(cmd).toMatch(/\$_\.ProcessId\s*-ne\s*\$PID/);
    expect(cmd).toMatch(/Contains\('quattro-layout-abc123'\)/);
  });

  it("strips all inherited QUATTRO_* variables and sets isolated home/port", () => {
    const env = daemonEnv("/tmp/test-home", 49123, {
      PATH: "/usr/bin",
      QUATTRO_HOME: "/real/home",
      QUATTRO_URL: "http://127.0.0.1:47821",
      QUATTRO_TOKEN: "secret",
      QUATTRO_GROUP: "2",
      QUATTRO_MEMBER: "pip",
      QUATTRO_OWNER: "/real/home",
      quattro_custom: "leak",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.QUATTRO_HOME).toBe("/tmp/test-home");
    expect(env.QUATTRO_PORT).toBe("49123");
    for (const k of [
      "QUATTRO_URL",
      "QUATTRO_TOKEN",
      "QUATTRO_GROUP",
      "QUATTRO_MEMBER",
      "QUATTRO_OWNER",
      "quattro_custom",
    ])
      expect(k in env).toBe(false);
  });

  it("reports failed removal after exhausting retries", () => {
    const messages = [];
    const ok = removeHome("/tmp/locked-home", {
      attempts: 2,
      delayMs: 1,
      rm: () => {
        const err = new Error("busy");
        err.code = "EBUSY";
        throw err;
      },
      wait: () => {},
      report: (msg) => messages.push(msg),
    });
    expect(ok).toBe(false);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/locked-home/);
    expect(messages[0]).toMatch(/EBUSY/);
  });

  // Stopping lists every process of the computer through PowerShell: 5 to 10 s when it is busy.
  it("closes log fd and removes temp home when the daemon exits immediately", async () => {
    const before = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("quattro-layout-")));
    await expect(startDaemon(process.execPath, { timeoutMs: 2000 })).rejects.toThrow(/daemon exited/);
    const after = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("quattro-layout-") && !before.has(n));
    expect(after).toEqual([]);
  }, 30_000);
});
