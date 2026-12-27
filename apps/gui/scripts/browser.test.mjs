// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { browserChannels, launchBrowser, LOCAL_STATE, prepareProfile } from "./browser.mjs";

describe("browser.mjs", () => {
  it("prepares a browser profile with the Windows lockout Local State", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-browser-test-"));
    try {
      const profile = prepareProfile(path.join(dir, "profile"));
      const written = JSON.parse(fs.readFileSync(path.join(profile, "Local State"), "utf8"));
      expect(written).toEqual(LOCAL_STATE);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("orders Chrome then Edge and deduplicates when Edge is preferred", () => {
    expect(browserChannels("chrome")).toEqual(["chrome", "msedge"]);
    expect(browserChannels("msedge")).toEqual(["msedge"]);
  });

  it("falls back from Chrome to Edge using the same prepared profile", async () => {
    const seen = [];
    const fakeBrowser = { ok: true };
    const browser = await launchBrowser(
      { headless: true },
      {
        launch: async (profile, opts) => {
          seen.push({
            channel: opts.channel,
            headless: opts.headless,
            hasLocalState: fs.existsSync(path.join(profile, "Local State")),
          });
          if (opts.channel === "chrome") throw new Error("chrome missing");
          return { browser: () => fakeBrowser };
        },
      },
    );
    expect(browser).toBe(fakeBrowser);
    expect(seen).toEqual([
      { channel: "chrome", headless: true, hasLocalState: true },
      { channel: "msedge", headless: true, hasLocalState: true },
    ]);
  });
});
