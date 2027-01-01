// The one renderer of the crystal map, with its canvas. Both stay for the life of the app and are carried from thread to
// thread: starting them costs more than any picture after that.
import { openContext } from "./context";
import type { MapCamera, MapRenderer, MapScene } from "./contract";

export type Theme = "dark" | "light";

/** Who shows the canvas now. */
export interface StageUser {
  /** A usable picture of what was asked for last is on the canvas. */
  ready(): void;
  /** The map cannot be drawn: show the plain one. */
  unavailable(): void;
}

interface Size {
  width: number;
  height: number;
  dpr: number;
}
interface Wanted {
  scene: MapScene;
  camera: MapCamera;
  theme: Theme;
}

/** After so many failures of a map that had worked (a lost context, say), the plain one stays until the app starts anew. */
const MOST_FAILURES = 3;

class Stage {
  readonly canvas = document.createElement("canvas");
  readonly works: boolean;
  private renderer: MapRenderer | null = null;
  private user: StageUser | null = null;
  private wanted: Wanted | null = null;
  private size: Size | null = null;
  /** The last scene: one that says the same keeps its light. */
  private scene: { given: MapScene; kept: MapScene; text: string } | null = null;

  constructor() {
    this.canvas.className = "cm-canvas";
    this.canvas.setAttribute("aria-hidden", "true");
    this.works = openContext(this.canvas) !== null;
    if (!this.works) return;
    const on = {
      ready: () => {
        worked = true;
        this.user?.ready();
      },
      unavailable: () => this.fail(),
    };
    void import("./render").then(
      ({ createMapRenderer }) => {
        if (stage !== this) return;
        this.renderer = createMapRenderer(this.canvas, on);
        if (this.size) this.renderer.resize(this.size.width, this.size.height, this.size.dpr);
        if (this.wanted) this.renderer.update(this.wanted.scene, this.wanted.camera, this.wanted.theme);
      },
      () => this.fail(),
    );
  }

  private fail() {
    if (stage !== this) return;
    stage = null;
    failures++;
    this.renderer?.dispose();
    this.canvas.remove();
    this.user?.unavailable();
  }

  show(place: Element, user: StageUser) {
    this.user = user;
    place.append(this.canvas);
  }

  leave(user: StageUser) {
    if (this.user !== user) return;
    this.user = null;
    this.canvas.remove();
  }

  resize(size: Size) {
    this.size = size;
    this.renderer?.resize(size.width, size.height, size.dpr);
  }

  update(given: MapScene, camera: MapCamera, theme: Theme) {
    if (this.scene?.given !== given) {
      const text = JSON.stringify(given);
      this.scene = { given, text, kept: this.scene?.text === text ? this.scene.kept : given };
    }
    this.wanted = { scene: this.scene.kept, camera, theme };
    this.renderer?.update(this.scene.kept, camera, theme);
  }
}

let stage: Stage | null = null;
let worked = false;
let failures = 0;

/** Null when the map cannot be drawn on this computer. */
export function crystalStage(): Stage | null {
  if (!stage && failures < (worked ? MOST_FAILURES : 1)) {
    stage = new Stage();
    if (!stage.works) {
      stage = null;
      failures = MOST_FAILURES;
    }
  }
  return stage;
}
