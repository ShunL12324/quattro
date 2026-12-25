// Design system, read in place from the repo's design/ folder (@design): globals first, then the
// stylesheets (icon motion reads the motion tokens when it loads), then the drawing libraries.
import "./design/setup";
import "./styles/index.css";
import "@design/js/lib/icons.js";
import "@design/js/lib/avatars.js";
import "@design/js/lib/engines.js";
import "@design/js/lib/logo.js";
import "@design/js/lib/wordmark.js";
import "@design/js/lib/groups.js";
import "@design/js/icon-motion.js";

import React from "react";
import ReactDOM from "react-dom/client";

import App from "./app/App";
import { installSurfaces } from "./design/surfaces";
import { initI18n } from "./i18n";
import { initialPrefs, startPrefs } from "./lib/prefs";
import { startUpdater } from "./lib/updater";
import { installTooltip } from "./ui/tooltip";

// theme and motion from the app settings (motion plays by default, whatever the OS says),
// then the update check
startPrefs();
installSurfaces();
startUpdater();
installTooltip();

// the language's text is loaded before anything renders, so nothing shows untranslated
void initI18n(initialPrefs().locale).then(() =>
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  ),
);
