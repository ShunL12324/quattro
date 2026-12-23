import { useEffect, useRef } from "react";

import { watchLight } from "./light.ts";
import { lampSize } from "./shader.ts";

/** The silver forms (`Member.form`); the boss is `wheel`. */
export const forms = [
  "coil",
  "frame",
  "petals",
  "ruffle",
  "propeller",
  "band",
  "chain",
  "wheel",
  "twist",
  "beads",
  "cross",
  "drop",
  "heart",
  "eight",
] as const;
export type Form = (typeof forms)[number];

/** How the light falls on it: `rest` dark, `work` a light going round, `ask` amber, `done` steady silver. */
export type Light = "rest" | "work" | "ask" | "done";

/** Who somebody is, wherever a part shows a person. */
export interface Face {
  name: string;
  form: Form;
  light: Light;
}

// stills.webp is the four states of the shader at t=0, one 192px column per form (`scripts/stills.mjs`).
const row = { rest: 0, done: 1, ask: 2, work: 3 };

function MovingLight({ form }: { form: Form }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => watchLight(ref.current!, form), [form]);
  // The lamp's own size: the browser scales it once, to whatever pixels the screen has.
  return <canvas ref={ref} width={lampSize} height={lampSize} />;
}

export function Avatar({ face, size }: { face: Face; size: 24 | 28 | 36 | 40 }) {
  const { form, light, name } = face;
  return (
    <span
      className="avatar"
      role="img"
      aria-label={name}
      title={name}
      data-form={form}
      data-light={light}
      data-size={size}
      style={{
        width: size,
        height: size,
        backgroundPosition: `${-forms.indexOf(form) * size}px ${-row[light] * size}px`,
      }}
    >
      {light === "work" && <MovingLight form={form} />}
    </span>
  );
}
