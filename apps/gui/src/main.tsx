import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/500.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
import "@fontsource/fragment-mono/400.css";
// Design system (shared with design/): globals first, then the drawing libraries.
import "./design/setup";
import "./design/lib/icons.js";
import "./design/lib/troupe.js";
import "./design/lib/avatars.js";
import "./design/lib/engines.js";
import "./design/lib/logo.js";
import "./design/lib/wordmark.js";
import "./design/icon-motion.js";
import "./styles/index.css";

import React from "react";
import ReactDOM from "react-dom/client";

import App from "./app/App";
import { initI18n } from "./i18n";
import { initialPrefs, startPrefs } from "./lib/prefs";
import { startUpdater } from "./lib/updater";

// theme and motion from the app settings (motion plays by default, whatever the OS says),
// then the update check
startPrefs();
startUpdater();

// the language's text is loaded before anything renders, so nothing shows untranslated
void initI18n(initialPrefs().locale).then(() =>
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  ),
);
