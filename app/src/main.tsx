import "@quattro/kit/kit.css";

import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { Home } from "./pages/Home.tsx";
import { Post } from "./pages/Post.tsx";

createRoot(document.getElementById("root")!).render(<App pages={{ Home, Post }} />);
