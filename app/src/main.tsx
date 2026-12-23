import "@quattro/kit/kit.css";

import { setTheme } from "@quattro/kit";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";

// (choosing one comes with the settings page)
setTheme("system");
createRoot(document.getElementById("root")!).render(<App />);
