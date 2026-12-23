import "@quattro/kit/kit.css";

import { setTheme } from "@quattro/kit";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { getPrefs } from "./prefs.ts";

setTheme(getPrefs().theme);
createRoot(document.getElementById("root")!).render(<App />);
