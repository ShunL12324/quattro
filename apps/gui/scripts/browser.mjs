// Starts the Chrome or Edge of this computer in a new profile, for the scripts that draw or check pages.
//
// In a new profile on Windows, Chrome looks whether the account has a blank password by signing in with one. That
// counts as a wrong password, and ten in ten minutes lock the account. The profile made here already has the answer,
// with a date that keeps Chrome from asking again (chrome/browser/password_manager/password_manager_util_win.cc).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { chromium } from "playwright-core";

const LOCAL_STATE = { password_manager: { os_password_blank: false, os_password_last_changed: "9223372036854775807" } };

/** Like `chromium.launch(options)`. The profile is removed when the script ends. */
export async function launchBrowser(options) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-browser-"));
  process.once("exit", () => {
    try {
      // (on Windows its files stay locked for a moment after the browser is gone)
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (e) {
      console.error(`left behind: ${profile} (${e.code})`);
    }
  });
  fs.writeFileSync(path.join(profile, "Local State"), JSON.stringify(LOCAL_STATE));
  // Only a persistent start takes a profile; its browser makes further contexts as any other.
  const context = await chromium.launchPersistentContext(profile, options);
  return context.browser();
}
