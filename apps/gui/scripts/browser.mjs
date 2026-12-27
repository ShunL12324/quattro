// Starts the Chrome or Edge of this computer in a new profile, for the scripts that draw or check pages.
//
// In a new profile on Windows, Chrome looks whether the account has a blank password by signing in with one. That
// counts as a wrong password, and ten in ten minutes lock the account. The profile made here already has the answer,
// with a date that keeps Chrome from asking again (chrome/browser/password_manager/password_manager_util_win.cc).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const LOCAL_STATE = {
  password_manager: { os_password_blank: false, os_password_last_changed: "9223372036854775807" },
};

const CHROME_PATHS = {
  win32: [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
    process.env["PROGRAMFILES(X86)"] &&
      path.join(process.env["PROGRAMFILES(X86)"], "Google/Chrome/Application/chrome.exe"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
  ].filter(Boolean),
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
};

/** Writes the Windows password-manager state into `profile` so Chrome/Edge never probes a blank password. */
export function prepareProfile(profile) {
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, "Local State"), JSON.stringify(LOCAL_STATE));
  return profile;
}

/** Ordered browser channels to try: preferred/LAYOUT_BROWSER/chrome first, then msedge. */
export function browserChannels(preferred = process.env.LAYOUT_BROWSER ?? "chrome") {
  return [...new Set([preferred || "chrome", "msedge"])];
}

/** Picks an installed channel for tools (such as playwright-cli) that take one channel in config. */
export function pickBrowserChannel(preferred = process.env.LAYOUT_BROWSER) {
  if (preferred) return preferred;
  const candidates = CHROME_PATHS[process.platform] ?? [];
  return candidates.some((p) => fs.existsSync(p)) ? "chrome" : "msedge";
}

/** Like `chromium.launch(options)` with Chrome-then-Edge fallback. The profile is removed when the script ends. */
export async function launchBrowser(options = {}, { launch } = {}) {
  let launchPersistent = launch;
  if (!launchPersistent) {
    const { chromium } = await import("playwright-core");
    launchPersistent = (profile, opts) => chromium.launchPersistentContext(profile, opts);
  }
  const profile = prepareProfile(fs.mkdtempSync(path.join(os.tmpdir(), "quattro-browser-")));
  process.once("exit", () => {
    try {
      // (on Windows its files stay locked for a moment after the browser is gone)
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (e) {
      console.error(`left behind: ${profile} (${e.code})`);
    }
  });
  const channels = browserChannels(options.channel);
  let lastError;
  for (const channel of channels) {
    try {
      // Only a persistent start takes a profile; its browser makes further contexts as any other.
      const context = await launchPersistent(profile, { ...options, channel });
      return context.browser();
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}
