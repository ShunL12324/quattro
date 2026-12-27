// @vitest-environment node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const runScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "run.mjs");

describe("layout/run.mjs", () => {
  it("exits 2 and lists valid windows when --in matches nothing", () => {
    const res = spawnSync(process.execPath, [runScript, "--in", "white", "--no-build"], {
      encoding: "utf8",
    });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/no windows match --in "white"/);
    expect(res.stderr).toMatch(/dark 1440×900/);
    expect(res.stderr).toMatch(/light 960×600/);
  });

  it("exits 0 on --list without starting services", () => {
    const res = spawnSync(process.execPath, [runScript, "--list"], {
      encoding: "utf8",
    });
    expect(res.status).toBe(0);
    expect(res.stdout.trim().length).toBeGreaterThan(0);
  });
});
