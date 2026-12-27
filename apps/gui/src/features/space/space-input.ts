// Pointer, touch, wheel, focus, and hit-testing handlers for the 3D space canvas.
import type { WebGLRenderer } from "three";

import { clamp, type Eye, give, PASSING, RESTING, type View } from "./camera";
import { put } from "./motion";
import { headBox, named, type Names } from "./names";
import { PAST } from "./plan";
import type { Now, Thing, Things, Thread } from "./things";

/** How far the map gives, in pixels, where it cannot be moved any further. */
const GIVE = 40;

export interface InputCalls {
  onThread(id: number | null): void;
  onPerson(name: string, thread: number): void;
  onTask(id: number): void;
  onAsk(thread: number, at: { x: number; y: number }): void;
}

export interface InputHost {
  host: HTMLElement;
  renderer: WebGLRenderer;
  signal: AbortSignal;
  calls: InputCalls;
  names: Names;
  things: Things;
  eye: Eye;
  probe: Eye;
  view: View;
  goal: View;
  unfolded: Set<number>;
  focused(): Thread | null;
  live(): Thread[];
  whole(): boolean;
  hasAll(): boolean;
  near(v: View, seen: number): { x: number; z: number };
  keep(seen: number): void;
  zoom(by: number, x: number, y: number): void;
  hover(x: Thing | null): void;
  go(id: number | null): void;
  setFree(): void;
  goOut(): void;
  put3d(first: boolean): void;
  wake(): void;
}

function under(input: InputHost, x: number, y: number): Thing | null {
  const { eye, view, things } = input;
  const n = { eye, view } as Now;
  const inside = ([x0, y0, x1, y1]: number[], up = 0) => x > x0 && x < x1 && y > y0 - up && y < y1;
  const front = <T extends { z: number }>(list: T[]) => list.sort((a, b) => b.z - a.z)[0] as T | undefined;
  const people = [...things.people.values()].filter(
    (o) => o.live && o.at && (o.h.open > 0.5 || named(o)) && inside(headBox(o, n)),
  );
  if (people.length) return people.sort((a, b) => b.at![2] - a.at![2])[0];
  const over = [...things.steps()].filter((o) => {
    if (o.h.open < 0.5) return false;
    const { h } = o;
    const to = (i: number, yOff: number) =>
      eye.at(h.x + h.k * (o.x + i * 53 * o.k), h.k * yOff, h.z + h.k * (o.z + i * 30 * o.k));
    return inside([...to(-1, o.look.top), ...to(1, 0)]);
  });
  if (over.length) return front(over)!;
  const p = eye.floor(x, y);
  const focus = input.focused();
  const on = (h: Thread) => !!p && Math.abs(p.x - h.x) < h.w / 2 && Math.abs(p.z - h.z) < h.d / 2;
  return input.live().find((h) => h !== focus && on(h)) ?? null;
}

function choose(input: InputHost, x: Thing, e: MouseEvent, word: boolean) {
  if (x.kind === "thread") {
    input.go(x.id);
    return input.calls.onThread(x.id);
  }
  if (x.kind === "job" && x.id === PAST) {
    if (!input.unfolded.delete(x.h.id)) input.unfolded.add(x.h.id);
    return input.put3d(false);
  }
  const asks = x.kind === "job" && x.job.is === "ask";
  if (asks) {
    const r = word && (e.target as Element).closest("button")?.getBoundingClientRect();
    return input.calls.onAsk(x.h.id, r ? { x: r.left, y: r.bottom } : { x: e.clientX, y: e.clientY });
  }
  if (x.kind === "person") input.calls.onPerson(x.name, x.h.id);
  else if (x.id > 0) input.calls.onTask(x.id);
}

interface DragState {
  fingers: Map<number, [number, number]>;
  grab: { x: number; y: number; p: ReturnType<Eye["floor"]> } | null;
  // (a drag may begin on a name too; the click after it is not meant)
  moved: boolean;
}

function handlePointerMove(
  input: InputHost,
  drag: DragState,
  e: PointerEvent,
  pos: [number, number],
  take: (id: number) => void,
) {
  const [x, y] = pos;
  if (!drag.fingers.has(e.pointerId)) {
    if (e.pointerType === "touch") return;
    const target = e.target as Element;
    const hit = input.names.of(target) ?? (target.closest("button") ? null : under(input, x, y));
    input.host.toggleAttribute("data-hot", !!hit);
    return input.hover(hit);
  }
  const before = [...drag.fingers.values()];
  drag.fingers.set(e.pointerId, [x, y]);
  if (before.length > 1) {
    const now = [...drag.fingers.values()];
    const wide = ([a, b]: [number, number][]) => Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
    drag.grab = null;
    return input.zoom(Math.log(wide(now) / wide(before)), (now[0][0] + now[1][0]) / 2, (now[0][1] + now[1][1]) / 2);
  }
  if (!drag.grab?.p) return;
  if (!drag.moved) {
    if (Math.hypot(x - drag.grab.x, y - drag.grab.y) < 5) return;
    if (!input.hasAll()) return;
    take(e.pointerId);
    if (!input.whole()) input.setFree();
  }
  const { probe, view, goal } = input;
  probe.look(view);
  const p = probe.floor(x, y);
  if (!p) return;
  const [x1, z1] = [view.x + drag.grab.p.x - p.x, view.z + drag.grab.p.z - p.z];
  const end = input.near({ x: x1, z: z1, s: view.s }, PASSING);
  const scale = Math.exp(view.s);
  const [dx, dz] = give(x1 - end.x, z1 - end.z, GIVE / scale);
  Object.assign(goal, { x: end.x + dx, z: end.z + dz });
  // (the hand holds it; what is further than the hand went, over a wide gap to the next thread, it glides)
  const step = Math.hypot(x - before[0][0], y - before[0][1]);
  if (Math.hypot(goal.x - view.x, goal.z - view.z) * scale < 2 * step + 12) {
    put(view, "x", goal.x);
    put(view, "z", goal.z);
  }
  input.wake();
}

export function bindSpaceInput(input: InputHost) {
  const { host, renderer, signal, names, calls } = input;
  const on = <K extends keyof HTMLElementEventMap>(
    kind: K,
    f: (e: HTMLElementEventMap[K]) => void,
    options: AddEventListenerOptions = {},
  ) => host.addEventListener(kind, f, { signal, ...options });
  const spot = (e: MouseEvent): [number, number] => {
    const r = host.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const drag: DragState = { fingers: new Map(), grab: null, moved: false };
  const take = (id: number) => {
    drag.moved = true;
    host.setPointerCapture(id);
    host.dataset.grabbing = "";
    input.hover(null);
  };
  on("pointerdown", (e) => {
    if (e.button) return;
    const [x, y] = spot(e);
    if (!drag.fingers.size) drag.moved = false;
    drag.fingers.set(e.pointerId, [x, y]);
    drag.grab = { x, y, p: input.eye.floor(x, y) };
    if (drag.fingers.size > 1) for (const id of drag.fingers.keys()) take(id);
  });
  on("pointermove", (e) => handlePointerMove(input, drag, e, spot(e), take));
  const drop = (e: PointerEvent) => {
    drag.fingers.delete(e.pointerId);
    drag.grab = null;
    if (drag.fingers.size) return;
    delete host.dataset.grabbing;
    if (!drag.moved || !input.hasAll()) return;
    // (let go, it glides back to where it may stay)
    input.keep(RESTING);
    input.wake();
  };
  on("pointerup", drop);
  on("pointercancel", drop);
  on("pointerleave", () => !drag.fingers.size && input.hover(null));
  on(
    "click",
    (e) => {
      if (drag.moved && e.detail) {
        drag.moved = false;
        e.stopPropagation();
        return;
      }
      const target = e.target as Element;
      if (names.home(target)) {
        input.goOut();
        return calls.onThread(null);
      }
      const word = names.leads(target) ?? names.of(target);
      const x = word ?? under(input, ...spot(e));
      if (x) choose(input, x, e, !!word);
    },
    { capture: true },
  );
  on(
    "wheel",
    (e) => {
      e.preventDefault();
      input.zoom(-clamp(e.deltaY, -120, 120) * (e.ctrlKey ? 0.012 : 0.0024), ...spot(e));
    },
    { passive: false },
  );
  on("focusin", (e) => input.hover(names.of(e.target as Element)));
  on("focusout", () => input.hover(null));
  renderer.domElement.addEventListener("webglcontextrestored", () => input.wake(), { signal });
}
