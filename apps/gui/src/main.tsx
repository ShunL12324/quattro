import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/500.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
import "@fontsource/fragment-mono/400.css";

import React from "react";
import ReactDOM from "react-dom/client";
// Motion always plays, whatever the OS "reduce animations" setting says (product decision).
document.documentElement.dataset.motion = "full";
// Design system (shared with design/): globals first, then the drawing libraries.
import "./design/setup";
import "./design/lib/icons.js";
import "./design/lib/troupe.js";
import "./design/lib/avatars.js";
import "./design/lib/engines.js";
import "./design/lib/logo.js";
import "./design/lib/wordmark.js";
import "./design/icon-motion.js";
import "./design/tokens.css";
import "./design/base.css";
import "./design/controls.css";
import "./design/identity.css";
import "./design/gauge.css";
import "./design/tasks.css";
import "./design/chat.css";
import "./design/composer.css";
import "./design/window.css";
import "./design/pages.css";
import "./app.css";

import App from "./app/App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
