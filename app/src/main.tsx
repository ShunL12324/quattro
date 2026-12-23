import "@quattro/kit/kit.css";

import { setTheme } from "@quattro/kit";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { getPrefs } from "./prefs.ts";
import { getText } from "./text.ts";

document.documentElement.lang = getText().locale === "zh" ? "zh-CN" : "en";
setTheme(getPrefs().theme);
createRoot(document.getElementById("root")!).render(<App />);
