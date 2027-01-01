// What the crystal map draws, and how the page talks to the renderer. Lengths are scene units; the floor is at y = -0.3.

/** done = clear, now = blue, ask = waits for the boss, bad = failed or stuck, todo = not started. */
export type MapState = "done" | "now" | "ask" | "bad" | "todo";

export interface MapScene {
  /** Metal platforms. */
  tiers: { id: string; x0: number; x1: number; z0: number; z1: number; top: number }[];
  /** A row of blocks, one for each step; `x`, `z` is its middle, `y` what it stands on, `w` the whole row. */
  tasks: { id: string; x: number; y: number; z: number; w: number; steps: number; done: number; state: MapState }[];
  /** Every piece runs along x or along z; `y` may change along it. */
  routes: { id: string; points: [number, number, number][]; state: "done" | "now" | "todo" }[];
  goal: { x: number; z: number; plates: number; done: number } | null;
}

export interface MapCamera {
  position: [number, number, number];
  target: [number, number, number];
  /** Degrees over the height of `picture`. */
  fov: number;
  /** The whole picture in CSS pixels; the canvas may show only a part of it. */
  picture: { width: number; height: number };
  /** The point p of the canvas (CSS pixels) shows the point (p - [x, y]) / scale of the picture. */
  view: { x: number; y: number; scale: number };
}

export interface MapRenderer {
  /**
   * Draws again; the last picture stays until then. The same `scene` object keeps its light, so that only the view is drawn.
   * `anew`: another map is opened, so the picture of another scene never stands in for this one.
   */
  update(scene: MapScene, camera: MapCamera, theme: "dark" | "light", anew?: boolean): void;
  resize(width: number, height: number, dpr: number): void;
  /** Draws nothing while nobody sees it, and goes on where it was. */
  pause(paused: boolean): void;
  dispose(): void;
}

export interface MapEvents {
  /** Once for each `update`, in the frame in which its first usable picture is on the canvas. */
  ready(): void;
  /** Show the plain map. `passing`: the computer was only too busy for a first picture, so the next try may work. */
  unavailable(reason: string, passing: boolean): void;
}
