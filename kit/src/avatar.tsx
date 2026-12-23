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

export function Avatar({ face, size }: { face: Face; size: 24 | 28 | 36 | 40 }) {
  return <span role="img" aria-label={face.name} data-form={face.form} data-light={face.light} data-size={size} />;
}
