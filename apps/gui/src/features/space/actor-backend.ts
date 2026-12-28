// Three.js WebGL backend for ActorStage: owns one lazy transparent WebGLRenderer and two real
// People rigs (live vs still) so idle and offscreen cards never disturb animating cards or pay
// per-frame cost, and disposes cleanly with explicit WebGL context release.
import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer } from "three";

import { framingForAct } from "./actor-poses";
import { type Act, type Pace, People, type Someone } from "./figures";

const FOV = 22;
const TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);
/** Camera elevation ratio (dy / dz) matching portraits.mjs downward angle so faces and props read clearly. */
const ELEVATION = 0.27;
const LANE_SPACING = 12;

export interface RenderableSlot {
  id: string;
  figure: string;
  act: Act;
  turn?: number;
  animated: boolean;
  pxW: number;
  pxH: number;
}

export interface ActorBackend {
  readonly canvas: HTMLCanvasElement;
  sync(slots: readonly RenderableSlot[], dark: boolean): void;
  stepLive(nowSec: number, still: boolean): Pace;
  stepStill(nowSec: number): void;
  render(slot: RenderableSlot): void;
  dispose(): void;
}

export type BackendFactory = (onContextLost: () => void) => ActorBackend;

export function createThreeBackend(onContextLost: () => void): ActorBackend {
  const renderer = new WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
    powerPreference: "low-power",
  });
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

  const laneById = new Map<string, number>();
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
      laneById.clear();
      const live: Someone[] = [];
      const still: Someone[] = [];
      let lane = 0;
      for (const s of slots) {
        const idx = lane++;
        laneById.set(s.id, idx);
        const entry: Someone = {
          id: s.id,
          figure: s.figure,
          act: s.act,
          x: idx * LANE_SPACING,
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
    },
    stepLive(nowSec, still) {
      // animate() skips the 64-instance foot shadow InstancedMesh (unused on cards, opacity 0).
      return livePeople.animate(nowSec, still);
    },
    stepStill(nowSec) {
      stillPeople.animate(nowSec, true);
    },
    render(slot) {
      const lane = laneById.get(slot.id);
      if (lane === undefined) return;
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
      const frame = framingForAct(slot.act);
      const span = aspect < 1 ? frame.span / aspect : frame.span;
      const dz = span / (2 * TAN_HALF_FOV);
      const laneX = lane * LANE_SPACING;
      camera.position.set(laneX + frame.cx, frame.cy + dz * ELEVATION, dz);
      camera.lookAt(laneX + frame.cx, frame.cy, 0);

      livePeople.group.visible = slot.animated;
      stillPeople.group.visible = !slot.animated;
      renderer.render(scene, camera);
    },
    dispose() {
      // Remove listener before forceContextLoss so intentional teardown does not mark WebGL unavailable.
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      laneById.clear();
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
