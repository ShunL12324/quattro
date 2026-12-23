import "../src/kit.css";

import { createRoot } from "react-dom/client";

import { Avatar, forms, type Light } from "../src/index.ts";

const lights: Light[] = ["rest", "work", "ask", "done"];

createRoot(document.getElementById("root")!).render(
  <>
    <h1>Quattro kit</h1>
    {forms.map((form) => (
      <p key={form}>
        {form}
        {lights.map((light) => (
          <Avatar key={light} face={{ name: `${form} ${light}`, form, light }} size={40} />
        ))}
      </p>
    ))}
  </>,
);
