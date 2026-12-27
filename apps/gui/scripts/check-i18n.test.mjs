// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { findMissingRustErrorCodes } from "./check-i18n.mjs";

function withTempRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-i18n-test-"));
  const daemonSrc = path.join(dir, "crates", "quattro", "src");
  const guiDir = path.join(dir, "apps", "gui");
  const tauriSrc = path.join(guiDir, "src-tauri", "src");
  fs.mkdirSync(daemonSrc, { recursive: true });
  fs.mkdirSync(path.join(tauriSrc, "nested"), { recursive: true });
  return Promise.resolve()
    .then(() => fn({ repoDir: dir, guiDir, daemonSrc, tauriSrc }))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

describe("check-i18n.mjs", () => {
  it("checks coded() error codes across all Rust files in src-tauri/src, not only lib.rs", () =>
    withTempRepo(({ repoDir, guiDir, daemonSrc, tauriSrc }) => {
      fs.writeFileSync(path.join(daemonSrc, "main.rs"), 'fn a() { coded("known_code", ()); }\n');
      fs.writeFileSync(path.join(tauriSrc, "lib.rs"), 'fn b() { coded("known_code", ()); }\n');
      fs.writeFileSync(path.join(tauriSrc, "settings.rs"), 'fn c() { coded("untranslated_settings", ()); }\n');
      fs.writeFileSync(path.join(tauriSrc, "nested", "extra.rs"), 'fn d() { coded("untranslated_nested", ()); }\n');

      const missing = findMissingRustErrorCodes(repoDir, guiDir, new Set(["known_code"]));
      expect(missing).toHaveLength(2);
      expect(
        missing.some((m) => m.includes("apps/gui/src-tauri/src/settings.rs") && m.includes("untranslated_settings")),
      ).toBe(true);
      expect(
        missing.some((m) => m.includes("apps/gui/src-tauri/src/nested/extra.rs") && m.includes("untranslated_nested")),
      ).toBe(true);
    }));
});
