// The one renderer of the crystal map, with its canvas. Both stay for the life of the app and are carried from thread to
// thread: starting them costs more than any picture after that.
import { openContext } from "./context";
import type { MapCamera, MapRenderer, MapScene } from "./contract";

export type Theme = "dark" | "light";

/** One opening of a map. Going back to a thread is another one: its old picture may be gone, or stand elsewhere. */
export interface Opening {
  shows: string;
}

/** Who shows the canvas now. */
interface StageUser {
  /** A usable picture of what was asked for last is on the canvas; `opening` came with it. */
  ready(opening: Opening): void;
  /** The map cannot be drawn: show the plain one. */
  unavailable(): void;
}

interface Size {
  width: number;
  height: number;
  dpr: number;
}
interface Wanted {
  opening: Opening;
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
  /** What `wanted` says; null when the next one must be drawn in any case. */
  private said: string | null = null;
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
        if (this.wanted) this.user?.ready(this.wanted.opening);
      },
      unavailable: (_: string, passing: boolean) => this.fail(passing),
    };
    document.addEventListener("visibilitychange", this.rest);
    // (also a renderer that cannot start ends here)
    void import("./render")
      .then(({ createMapRenderer }) => {
        if (stage !== this) return;
        this.renderer = createMapRenderer(this.canvas, on);
        this.rest();
        if (this.size) this.renderer.resize(this.size.width, this.size.height, this.size.dpr);
        if (this.wanted) this.renderer.update(this.wanted.scene, this.wanted.camera, this.wanted.theme);
      })
      .catch(() => this.fail());
  }

  /** Nothing is drawn while nobody sees it. */
  private readonly rest = () => this.renderer?.pause(!this.user || document.hidden);

  private fail(passing = false) {
    if (stage !== this) return;
    stage = null;
    if (!passing) failures++;
    document.removeEventListener("visibilitychange", this.rest);
    this.renderer?.dispose();
    this.canvas.remove();
    this.user?.unavailable();
  }

  show(place: Element, user: StageUser) {
    this.user = user;
    this.said = null;
    place.append(this.canvas);
    this.rest();
  }

  leave(user: StageUser) {
    if (this.user !== user) return;
    this.user = null;
    this.canvas.remove();
    this.rest();
  }

  resize(size: Size) {
    this.size = size;
    this.renderer?.resize(size.width, size.height, size.dpr);
  }

  update(given: MapScene, camera: MapCamera, theme: Theme, opening: Opening) {
    if (this.scene?.given !== given) {
      const text = JSON.stringify(given);
      this.scene = { given, text, kept: this.scene?.text === text ? this.scene.kept : given };
    }
    const anew = this.wanted?.opening !== opening;
    // (another thread changed, and this one says the same: its picture stays)
    const said = JSON.stringify([camera, theme]);
    if (!anew && this.wanted?.scene === this.scene.kept && this.said === said) return;
    this.said = said;
    this.wanted = { scene: this.scene.kept, camera, theme, opening };
    this.renderer?.update(this.scene.kept, camera, theme, anew);
  }
}

let stage: Stage | null = null;
let worked = false;
let failures = 0;

/** Null when the map cannot be drawn on this computer. After a start that was only too slow it begins anew. */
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
