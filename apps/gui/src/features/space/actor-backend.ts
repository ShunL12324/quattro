// Three.js WebGL backend for ActorStage: owns one lazy transparent WebGLRenderer and two real
// People rigs (live vs still), isolates the single target mesh per render so N visible characters
// submit strictly N character draws (never N^2), and disposes with explicit WebGL context release.
import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer } from "three";

import { framingForAct } from "./actor-poses";
import { type Act, type Pace, People, type Someone } from "./figures";

const FOV = 22;
const TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);
/** Camera elevation ratio (dy / dz) matching portraits.mjs downward angle so faces and props read clearly. */
const ELEVATION = 0.27;

export interface RenderableSlot {
  id: string;
  figure: string;
  act: Act;
  sits?: boolean;
  turn?: number;
  animated: boolean;
  pxW: number;
  pxH: number;
}

export interface ActorBackend {
  readonly canvas: HTMLCanvasElement;
  sync(slots: readonly RenderableSlot[], dark: boolean): void;
  stepLive(nowSec: number, still: boolean): Pace;
  stepOne(id: string, animated: boolean, nowSec: number, still: boolean): Pace;
  render(slot: RenderableSlot): boolean;
  dispose(): void;
}

export type BackendFactory = (onContextLost: () => void) => ActorBackend;

export interface ActorRendererLike {
  readonly domElement: HTMLCanvasElement;
  setClearColor(color: number, alpha: number): void;
  setPixelRatio(ratio: number): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  render(scene: Scene, camera: PerspectiveCamera): void;
  dispose(): void;
  forceContextLoss(): void;
}

function createDefaultRenderer(): ActorRendererLike {
  return new WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
    powerPreference: "low-power",
  });
}

export function createThreeBackend(
  onContextLost: () => void,
  createRenderer: () => ActorRendererLike = createDefaultRenderer,
): ActorBackend {
  const renderer = createRenderer();
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(1);

  const livePeople = new People();
  const stillPeople = new People();
  livePeople.shadeOf("#000", 0);
  stillPeople.shadeOf("#000", 0);

  const sun = new DirectionalLight("#fff", 1.8);
  sun.position.set(-420, 900, 700);
  const scene = new Scene().add(new HemisphereLight("#fff", "#777", 1.8), sun, livePeople.group, stillPeople.group);
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 50);

  const onLost = (event: Event) => {
    event.preventDefault();
    onContextLost();
  };
  renderer.domElement.addEventListener("webglcontextlost", onLost);

  let renderW = 0;
  let renderH = 0;
  let lastAspect = 1;

  const setFog = (dark: boolean) => {
    if (dark) {
      livePeople.fog.value.setRGB(0.16, 0.16, 0.18);
      stillPeople.fog.value.setRGB(0.16, 0.16, 0.18);
    } else {
      livePeople.fog.value.setRGB(0.68, 0.68, 0.68);
      stillPeople.fog.value.setRGB(0.68, 0.68, 0.68);
    }
  };

  return {
    canvas: renderer.domElement,
    sync(slots, dark) {
      setFog(dark);
      const live: Someone[] = [];
      const still: Someone[] = [];
      for (const s of slots) {
        // Every character sits at origin and is isolated one-at-a-time in render().
        const entry: Someone = {
          id: s.id,
          figure: s.figure,
          act: s.act,
          sits: s.sits,
          x: 0,
          y: 0,
          z: 0,
          h: 1,
          turn: s.turn,
        };
        if (s.animated) live.push(entry);
        else still.push(entry);
      }
      livePeople.set(live);
      stillPeople.set(still);
      livePeople.hideAll();
      stillPeople.hideAll();
    },
    stepLive(nowSec, still) {
      // animate() skips the 64-instance foot shadow InstancedMesh (unused on cards, opacity 0).
      return livePeople.animate(nowSec, still);
    },
    stepOne(id, animated, nowSec, still) {
      const group = animated ? livePeople : stillPeople;
      return group.animateOne(id, nowSec, animated ? still : true);
    },
    render(slot) {
      const group = slot.animated ? livePeople : stillPeople;
      const mesh = group.meshOf(slot.id);
      if (!mesh) return false;
      if (renderW !== slot.pxW || renderH !== slot.pxH) {
        renderer.setSize(slot.pxW, slot.pxH, false);
        renderW = slot.pxW;
        renderH = slot.pxH;
      }
      const aspect = slot.pxW / slot.pxH;
      if (aspect !== lastAspect) {
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
        lastAspect = aspect;
      }
      const frame = framingForAct(slot.act, slot.sits);
      const span = aspect < 1 ? frame.span / aspect : frame.span;
      const dz = span / (2 * TAN_HALF_FOV);
      camera.position.set(frame.cx, frame.cy + dz * ELEVATION, dz);
      camera.lookAt(frame.cx, frame.cy, 0);

      livePeople.group.visible = slot.animated;
      stillPeople.group.visible = !slot.animated;
      mesh.visible = true;
      try {
        renderer.render(scene, camera);
      } finally {
        mesh.visible = false;
      }
      return true;
    },
    dispose() {
      // Remove listener before forceContextLoss so intentional teardown does not mark WebGL unavailable.
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      livePeople.dispose();
      stillPeople.dispose();
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        // Ignore environments without WEBGL_lose_context.
      }
      renderer.domElement.width = 0;
      renderer.domElement.height = 0;
    },
  };
}
