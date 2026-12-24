import "@quattro/kit/kit.css";

import { setTheme } from "@quattro/kit";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { isMac, isTauri } from "./connection.ts";
import { openCommandClicks } from "./macLinks.ts";
import { matchTitleBar } from "./macTitleBar.ts";
import { getPrefs } from "./prefs.ts";
import { getText } from "./text.ts";
import { startUpdater } from "./updater.ts";

document.documentElement.lang = getText().locale === "zh" ? "zh-CN" : "en";
setTheme(getPrefs().theme);
if (isTauri() && isMac()) {
  openCommandClicks();
  matchTitleBar();
  void import("./macMenu.ts").then(({ installMacMenu }) => installMacMenu()).catch(console.error);
}
startUpdater();
createRoot(document.getElementById("root")!).render(<App />);
