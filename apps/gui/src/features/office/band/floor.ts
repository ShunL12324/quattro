// The office floor: desk groups with their people, seen from above. The page says who is where and does what; the floor
// moves people there, and tells the page where everything is, so that the page can write its words over it.
import { loadKit } from "../live/figures";
import { callClip, Life } from "../live/life";
import { P } from "../live/poses";
import {
  CORNER,
  desks,
  ground,
  HAIR,
  lounge,
  type Pack,
  pack,
  type Pod,
  reach,
  type Seat,
  seen,
  type Spot,
  TEXT,
} from "./plan";
import { type Rgb, Stage } from "./scene";
import { round, smooth } from "./way";

export type State = "work" | "ask" | "failed" | "still";
export type Does = "type" | "read" | "watch" | "talk" | "ask" | "stuck" | "wait" | "free";
export interface Group {
  id: string;
  state: State;
}
export interface Person {
  name: string;
  figure: string;
  /** The group they work in; null for whoever is free. */
  at: string | null;
  does: Does;
  /** Has a desk of their own beside the groups, for when they are at none of these. */
  lead?: boolean;
}
export interface FloorState {
  /** In the order they should stand, the most urgent first. */
  groups: Group[];
  /** The lead's desk stands after so many of them. */
  ahead: number;
  people: Person[];
}
type Point = { x: number; y: number };
/** Where a group is, in px of the host. The lead's desk is "lead", the sofas are "free". */
export interface Place {
  id: string;
  /** Of its patch: back left, back right, front right, front left. */
  corners: Point[];
  /** Where its text begins: nothing stands in the 40 px below, as wide as `width`. */
  label: Point;
  width: number;
  /** How far it is in the picture, 0 to 1. */
  shown: number;
}
export interface Calls {
  theme: "dark" | "light";
  /** Where the file of the figures is, if not beside the app. */
  people?: string;
  /** Where the page writes, over the host: the wheel turns the floor there too. */
  words?: HTMLElement | null;
  onGroup(id: string): void;
  onPerson(name: string): void;
  onFree(): void;
  onHover(id: string | null, name: string | null): void;
  /** There is no graphics card to speak of: nothing will be seen here, the places are still told. */
  onFail?(): void;
  /** Whenever something is somewhere else. `more`: where it goes on beyond a side, how much of it
   *  there (px) is not whole and goes out of sight; else 0. */
  onPlace(places: Place[], view: { scale: number; more: { left: number; right: number } }): void;
}
export interface Floor {
  set(state: FloorState): void;
  /** Goes to a group, or back to all of them. `from`: where the host was on the screen until now. */
  look(id: string | null, how?: { from?: DOMRect; ms?: number }): void;
  /** To the columns beyond a side. */
  side(to: -1 | 1): void;
  theme(to: "dark" | "light"): void;
  hover(id: string | null): void;
  stop(): void;
}

const LEAD = "lead";
const FREE = "free";
/** The corners of sofas beside the first one. */
const isCorner = (id: string) => id.startsWith("free ");
const corner = (i: number) => (i ? `free ${i}` : FREE);
/** Units a second, how soon somebody is that fast, and how quickly they turn. */
const [SPEED, START, TURN] = [1.25, 3.2, 11];
/** So many walk at a time; the others are there at once. */
const WALKERS = 8;
/** Pictures a second for the people's own small movement: while the window is in front, and behind others. */
const [FRONT, BEHIND] = [30, 10];
const GLIDE = 520;
/** Until a new pose has come to rest (s). */
const SETTLES = 1.8;
/** So far from a side a text goes: clear of the picture's edge, and of the arrow. */
const [EDGE, ARROW] = [16, 48];
const ROOM = { top: 8, side: 20, bottom: 2, arrow: ARROW, edge: EDGE };
/** As wide as a text gets, about. */
const WORDS = 240;
/** So long after the wheel has turned the columns come to rest (ms). */
const RESTS = 160;

/** Moves softly from one value to the next. */
class Soft {
  constructor(
    public value: number,
    public to = value,
  ) {}
  /** Whether it still moves. */
  step(dt: number, pace: number) {
    if (this.value === this.to) return false;
    this.value += (this.to - this.value) * (1 - Math.exp(-pace * dt));
    if (Math.abs(this.to - this.value) < 0.003) this.value = this.to;
    return true;
  }
  jump() {
    this.value = this.to;
  }
}
interface Desk extends Seat {
  /** On its way from where it was: these run to 0. */
  dx: number;
  dy: number;
  /** How far the chair is pulled out, and whether its screen and lamp are on. */
  out: Soft;
  lit: Soft;
  /** How far the page on the screen has gone. */
  page: number;
}
interface Stand {
  id: string;
  group: Group | null;
  pod: Pod;
  seats: Desk[];
  /** The most who ever sat here: a group keeps its desks while it is there. */
  room: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  seen: Soft;
  dim: Soft;
  over: Soft;
  tone: [Soft, Soft, Soft];
  /** Of its text, in units: from the middle to the left, and down. */
  text: { x: number; y: number; width: number };
}
interface Step {
  clip: string;
  way?: Spot[];
  dur?: number;
  face?: number;
  gone: number;
  long: number;
}
interface Body {
  who: Person;
  life: Life | null;
  seed: number;
  at: Stand | null;
  seat: number;
  x: number;
  y: number;
  a: number;
  walked: number;
  speed: number;
  steps: Step[];
  seen: Soft;
  /** Nearly gone while they walk past a text: it can be read all the time. */
  past: Soft;
  dim: number;
  /** Their own time: it stands still for whoever is not at work, after the last movement has run out. */
  time: number;
  until: number;
}

const { min, max, abs, hypot } = Math;
const hash = (name: string) => [...name].reduce((h, c) => (Math.imul(h, 31) + c.codePointAt(0)!) >>> 0, 5);
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2);
const local = (s: { x: number; y: number; a: number }, x: number, y: number): Spot => [
  s.x + x * Math.cos(s.a) - y * Math.sin(s.a),
  s.y + x * Math.sin(s.a) + y * Math.cos(s.a),
];
const mix = (a: Rgb, b: Rgb, k: number): Rgb => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * k) as unknown as Rgb;

let kit: ReturnType<typeof loadKit> | null = null;

export function mountFloor(host: HTMLElement, calls: Calls): Floor {
  const over = new AbortController();
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;opacity:0;transition:opacity 240ms";
  canvas.setAttribute("aria-hidden", "true");
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  host.append(canvas);
  host.style.touchAction = "pan-y";

  let stage: Stage | null = null;
  let theme = calls.theme;
  let [width, height] = [0, 0];
  let layout: Pack | null = null;
  let given = false;
  let near: string | null = null;
  let pointed: { id: string | null; name: string | null } = { id: null, name: null };
  /** How far the whole floor is moved to the side, in px. */
  let slid = 0;
  let drag: { x: number; from: number; on: boolean } | null = null;
  const stands = new Map<string, Stand>();
  const bodies = new Map<string, Body>();
  /** What is seen: the middle and the length of a px. */
  let view = { u: 0, v: 0, px: 1 / 60 };
  let trip: { from: typeof view; since: number; ms: number; turns: boolean } | null = null;
  let glide: { since: number } | null = null;
  let paint = { patch: [0, 0, 0] as Rgb, ask: [0, 0, 0] as Rgb, failed: [0, 0, 0] as Rgb };

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  /** Too slow for this computer: pictures only when something changes, until then. */
  let slow = 0;
  const calm = () => {
    const { motion } = document.documentElement.dataset;
    return (motion ? motion === "reduce" : still.matches) || performance.now() < slow;
  };

  // ------------------------------------------------------------------------------------------------------- colours
  function colours() {
    const probe = document.createElement("i");
    probe.style.cssText = "position:absolute;background:var(--surface-column)";
    host.append(probe);
    const pen = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
    pen.fillStyle = theme === "dark" ? "#242424" : "#ffffff";
    pen.fillRect(0, 0, 1, 1);
    pen.fillStyle = getComputedStyle(probe).backgroundColor;
    pen.fillRect(0, 0, 1, 1);
    probe.remove();
    const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
    const page: Rgb = [r / 255, g / 255, b / 255];
    const dark = theme === "dark";
    const ink: Rgb = dark ? [1, 1, 1] : [0.09, 0.1, 0.2];
    const floor = dark ? 0.045 : 0.06;
    const patch = mix(page, ink, dark ? 0.085 : 0.135);
    paint = {
      patch,
      ask: mix(patch, dark ? [0.86, 0.6, 0.2] : [0.96, 0.7, 0.24], dark ? 0.15 : 0.22),
      failed: mix(patch, dark ? [0.86, 0.3, 0.27] : [0.93, 0.36, 0.32], dark ? 0.18 : 0.2),
    };
    stage?.dress([...ink, floor], patch, dark ? 1.5 : 1, dark ? "#a9c6ea" : "#cfe0f3");
    for (const s of stands.values()) tint(s);
  }
  function tint(s: Stand) {
    const to = s.group?.state === "ask" ? paint.ask : s.group?.state === "failed" ? paint.failed : paint.patch;
    s.tone.forEach((c, i) => (c.to = to[i]));
  }

  // -------------------------------------------------------------------------------------------------------- layout
  const order = () => {
    const free = [...stands.values()].filter((s) => s.id === FREE || isCorner(s.id));
    const lead = stands.get(LEAD);
    const all = groups.flatMap((g) => stands.get(g.id) ?? []);
    // (where nobody has work, the people come first)
    const quiet = groups.every((g) => g.state === "still");
    const own = lead ? [lead] : [];
    return quiet ? [...own, ...free, ...all] : [...all.slice(0, ahead), ...own, ...all.slice(ahead), ...free];
  };
  let groups: Group[] = [];
  let ahead = 0;

  /** Puts everything where it belongs in a box of this size; `softly`: it moves there. */
  function arrange(softly: boolean) {
    const all = order();
    if (!width || !height || !all.length) return;
    layout = pack(
      all.map((s) => s.pod),
      { width, height, ...ROOM, top: height < 150 ? 2 : ROOM.top, bottom: height < 150 ? 0 : ROOM.bottom },
    );
    const k = layout.scale;
    const old = all.map((s) => [s.x + s.dx, s.y + s.dy, s.text.width] as const);
    all.forEach((s, i) => {
      const at = layout!.at[i];
      [s.x, s.y] = ground(at.x / k, -at.y / k);
      s.text = { x: (at.x - at.left) / k, y: (at.text - at.y) / k, width: at.width / k };
      const fresh = !old[i][2];
      s.dx = softly && !fresh ? old[i][0] - s.x : 0;
      s.dy = softly && !fresh ? old[i][1] - s.y : 0;
    });
    if (!drag) slid = nearest(slid);
  }
  /** What is to be seen: a group, or as much as fits of all. */
  function goal(): typeof view {
    const s = near === null ? undefined : stands.get(near);
    if (s && s.seen.to) {
      const r = reach(s.pod);
      const up = r.up + HAIR;
      const free = height - ROOM.top - ROOM.bottom - TEXT;
      const k = max(26, min(128, free / (up + r.down), (width - 2 * ROOM.side) / (2 * r.side)));
      const y = ROOM.top + max(0, free - (up + r.down) * k) / 2 + up * k;
      const [u, v] = seen(s.x, s.y);
      return { u, v: v + (y - height / 2) / k, px: 1 / k };
    }
    const k = layout?.scale ?? 60;
    return { u: (slid + width / 2) / k, v: -height / 2 / k, px: 1 / k };
  }
  const screen = (u: number, v: number): Point => ({
    x: width / 2 + (u - view.u) / view.px,
    y: height / 2 - (v - view.v) / view.px,
  });
  const onScreen = (x: number, y: number, z = 0) => screen(...seen(x, y, z));
  const middle = (s: Stand): Spot => [s.x + s.dx, s.y + s.dy];

  /** Where texts are: their middle, their upper edge, and half as wide. */
  let texts: { x: number; y: number; half: number }[] = [];
  /** Whether somebody is behind a text, or just about to be. */
  function covers(b: Body) {
    const p = onScreen(b.x, b.y);
    const [side, high] = [0.35 / view.px + 4, 1.3 / view.px + 8];
    return texts.some((t) => abs(p.x - t.x) < t.half + side && p.y > t.y - 8 && p.y - high < t.y + TEXT);
  }
  /** How much at each side belongs to columns that are not whole there. */
  function cutOff() {
    const [left, right] = [canSlide() && slid > 1, canSlide() && slid < layout!.width - width - 1];
    const at = layout?.at ?? [];
    const before = at.filter((c) => c.left - slid < ARROW - 2).map((c) => c.left + c.width - slid);
    const after = at.filter((c) => c.left + c.width - slid > width - ARROW + 2).map((c) => slid + width - c.left);
    return { left: left ? max(ARROW, ...before) : 0, right: right ? max(ARROW, ...after) : 0 };
  }
  function tell() {
    // (where there is more to a side, the arrow that goes there stands in the corner)
    const more = cutOff();
    const [from, to] = [more.left ? ARROW : EDGE, width - (more.right ? ARROW : EDGE)];
    // (on the way to a group no text runs across the others: theirs go first, its own comes at the end)
    const come = trip?.turns ? min(1, (performance.now() - trip.since) / trip.ms) : 1;
    const places = order()
      .filter((s) => !isCorner(s.id))
      .map((s): Place => {
        const [x, y] = middle(s);
        const at = onScreen(x, y);
        const label = { x: at.x - s.text.x / view.px, y: at.y + s.text.y / view.px };
        const { hx, hy } = s.pod;
        const corners = [
          [-hx, hy],
          [hx, hy],
          [hx, -hy],
          [-hx, -hy],
        ].map(([i, j]) => onScreen(x + i, y + j));
        const [left, right] = [min(label.x, corners[3].x), max(...corners.map((c) => c.x))];
        const inside = (min(right, width - EDGE) - max(left, EDGE)) / max(1, right - left);
        // (a text is never seen cut off: it goes before it reaches a side; that of the open thread stands in the middle)
        const cut = s.id === near ? 0 : max(from - label.x, label.x + s.text.width / view.px - to, 0);
        const turn = near === null ? 1 : s.id === near ? max(0, come * 2 - 1) : max(0, 1 - come * 4);
        const shown = max(0, min(1, (inside - 0.45) / 0.45, 1 - cut / 12)) * s.seen.value * turn;
        return { id: s.id, corners, label, width: s.text.width / view.px, shown };
      });
    texts = places
      .filter((p) => p.shown > 0.1)
      .map(({ id, corners, label, width: wide }) => {
        const half = min(wide, WORDS) / 2;
        const x = id === near ? (corners[0].x + corners[2].x) / 2 : label.x + half;
        return { x, y: label.y, half };
      });
    calls.onPlace(places, { scale: 1 / view.px, more });
  }

  // -------------------------------------------------------------------------------------------------------- people
  const seatOf = (b: Body) => b.at?.seats[b.seat];
  /** Where somebody is who is at their place. */
  function home(b: Body): { x: number; y: number; a: number } {
    const s = seatOf(b)!;
    const [x, y] = middle(b.at!);
    return { x: x + s.x + s.dx, y: y + s.y + s.dy, a: s.a };
  }
  /** Whose hands and screens move: everybody else holds still. */
  const works = (b: Body) =>
    /type|read|watch|talk/.test(b.who.does) && (b.at?.id === LEAD || /work|ask/.test(b.at?.group?.state ?? ""));
  const upright = (b: Body) =>
    b.steps.length > 0 || seatOf(b)?.on === "feet" || (seatOf(b)?.on === "desk" && /ask|wait/.test(b.who.does));
  function clip(b: Body) {
    const on = seatOf(b)?.on;
    if (on === "sofa") return "rest";
    if (on === "feet") return "about";
    const { does } = b.who;
    if (does === "free") return "idle";
    if (does !== "talk") return does;
    return callClip(true, Math.floor((b.time + (b.seed % 7)) / 3.1) % 2 === 0, ((b.seed % 3) - 1) as -1 | 0 | 1);
  }
  /** From a place to the free floor beside its group: [the place, …, outside]. */
  function out(s: Stand, seat: Seat): Spot[] {
    const at = { x: s.x + seat.x, y: s.y + seat.y, a: seat.a };
    const here: Spot = [at.x, at.y];
    const edge = (y: number, x: number): Spot => [x, s.y + (y > s.y ? 1 : -1) * (s.pod.hy + 0.22)];
    if (seat.on === "desk") {
      const beside = local(at, 0.52, 0.12);
      return [here, beside, edge(at.y + Math.cos(at.a), beside[0])];
    }
    const front = seat.on === "sofa" ? local(at, 0, -0.5) : here;
    return [here, ...(seat.on === "sofa" ? [front] : []), edge(-Infinity, front[0])];
  }
  function walk(b: Body, from: Spot[]) {
    const to = out(b.at!, seatOf(b)!).reverse();
    const blocks = [...stands.values()].map((s) => ({ x: s.x, y: s.y, hx: s.pod.hx + 0.08, hy: s.pod.hy + 0.08 }));
    const way = smooth([...from, ...round(from[from.length - 1], to[0], blocks).slice(1, -1), ...to]);
    const long = way.reduce((n, p, i) => (i ? n + hypot(p[0] - way[i - 1][0], p[1] - way[i - 1][1]) : 0), 0);
    const sits = seatOf(b)!.on !== "feet";
    b.steps = [
      { clip: "about", dur: 0.4, gone: 0, long: 0 },
      { clip: "walk", way, gone: 0, long },
      ...(sits ? [{ clip: "about", dur: 0.35, face: seatOf(b)!.a, gone: 0, long: 0 }] : []),
    ];
  }
  function settle(b: Body) {
    b.until = clock + SETTLES;
    b.steps = [];
    b.speed = 0;
    if (b.at) Object.assign(b, home(b));
  }

  function set(state: FloorState) {
    const now = performance.now();
    const first = !given;
    given = true;
    const softly = !first && !calm() && awake();
    // who sits where: everybody keeps their place as long as they stay
    const want = new Map<string, Person[]>();
    const put = (id: string, p: Person) => want.set(id, [...(want.get(id) ?? []), p]);
    const known = new Set(state.groups.map((g) => g.id));
    for (const p of state.people) put(p.at !== null && known.has(p.at) ? p.at : p.lead ? LEAD : FREE, p);
    // (the free ones: as many corners as they need, each stays in theirs)
    const free = want.get(FREE) ?? [];
    const corners = Array.from({ length: Math.max(1, Math.ceil(free.length / CORNER)) }, (_, i) => corner(i));
    want.set(FREE, []);
    const homeless = free.filter((p) => {
      const id = bodies.get(p.name)?.at?.id;
      const stays = id !== undefined && corners.includes(id) && (want.get(id)?.length ?? 0) < CORNER;
      if (stays) put(id, p);
      return !stays;
    });
    for (const p of homeless) {
      const many = corners.map((id) => want.get(id)?.length ?? 0);
      put(corners[many.indexOf(min(...many))], p);
    }
    const before = new Map(
      [...bodies].map(([name, b]) => [name, b.at && !b.steps.length ? out(b.at, seatOf(b)!) : null]),
    );
    const last = new Map([...bodies].map(([name, b]) => [name, { at: b.at, seat: b.seat }]));
    ({ groups, ahead } = state);
    for (const id of [LEAD, ...groups.map((g) => g.id), ...corners]) {
      const here = want.get(id) ?? [];
      let s = stands.get(id);
      if (!here.length && (id === LEAD || (id === FREE && !s))) {
        if (id === LEAD) stands.delete(id);
        if (id === LEAD || state.people.every((p) => p.lead)) continue;
      }
      const room = max(
        s?.room ?? 0,
        here.length,
        id === LEAD ? 1 : isCorner(id) ? CORNER : id === FREE ? (here.length > 3 ? CORNER : 1) : 2,
      );
      if (!s || s.room !== room) {
        const pod = corners.includes(id)
          ? lounge(room, id !== FREE)
          : desks(room, id === LEAD || (room < 3 && hash(id) % 3 === 0));
        const seats = pod.seats.map((seat, i): Desk => {
          const old = s?.seats[i];
          return {
            ...seat,
            dx: old && softly && id !== FREE ? old.x + old.dx - seat.x : 0,
            dy: old && softly && id !== FREE ? old.y + old.dy - seat.y : 0,
            out: old?.out ?? new Soft(0),
            lit: old?.lit ?? new Soft(0),
            page: old?.page ?? i * 1.7,
          };
        });
        if (s) Object.assign(s, { pod, seats, room });
        else {
          const soft = () => new Soft(0);
          s = {
            ...{ id, pod, seats, room, group: null, x: 0, y: 0, dx: 0, dy: 0 },
            ...{ seen: new Soft(softly ? 0 : 1, 1), dim: soft(), over: soft(), tone: [soft(), soft(), soft()] },
            text: { x: 0, y: 0, width: 0 },
          };
          stands.set(id, s);
          tint(s);
          s.tone.forEach((c) => c.jump());
        }
      }
      s.group = groups.find((g) => g.id === id) ?? null;
      s.seen.to = 1;
      tint(s);
      const taken = new Set<number>();
      const free: Person[] = [];
      for (const p of here) {
        const b = bodies.get(p.name);
        if (b && b.at === s && b.seat < s.seats.length && !taken.has(b.seat)) taken.add(b.seat);
        else free.push(p);
      }
      for (const p of free) {
        let i = 0;
        while (taken.has(i)) i++;
        taken.add(i);
        const old = bodies.get(p.name);
        if (old) Object.assign(old, { at: s, seat: i });
        else
          bodies.set(p.name, {
            ...{ who: p, life: null, seed: hash(p.name), at: s, seat: i, x: 0, y: 0, a: 0, walked: 0, speed: 0 },
            ...{
              steps: [],
              dim: 0,
              seen: new Soft(first ? 1 : 0, 1),
              past: new Soft(1),
              time: hash(p.name) % 60,
              until: 0,
            },
          });
      }
    }
    for (const [id, s] of stands)
      if (id !== LEAD && !corners.includes(id) && !known.has(id)) {
        s.seen.to = 0;
        s.group = null;
        if (!softly) stands.delete(id);
      }
    const names = new Set(state.people.map((p) => p.name));
    for (const [name, b] of bodies)
      if (!names.has(name)) {
        b.seen.to = 0;
        if (!softly) bodies.delete(name);
      }
    for (const p of state.people) {
      const b = bodies.get(p.name)!;
      if (b.who.figure !== p.figure) b.life = null;
      if (b.who.does !== p.does) b.until = clock + SETTLES;
      b.who = p;
      b.seen.to = 1;
    }
    arrange(softly);
    if (softly) glide = { since: now };
    // whoever has another place now walks there
    let walkers = [...bodies.values()].filter((b) => b.steps.length).length;
    for (const [name, b] of bodies) {
      const was = last.get(name);
      const moved = !!was && (was.at !== b.at || was.seat !== b.seat);
      if (!was || !names.has(name)) {
        if (!was) settle(b);
        continue;
      }
      if (!moved && !b.steps.length) continue;
      if (!softly || (!b.steps.length && walkers >= WALKERS)) {
        settle(b);
        continue;
      }
      if (!b.steps.length) walkers++;
      // (from the desk that has just been moved: the way begins where they are)
      const from = before.get(name);
      const [dx, dy] = from ? [b.x - from[0][0], b.y - from[0][1]] : [0, 0];
      walk(b, from ? from.map(([x, y]): Spot => [x + dx, y + dy]) : [[b.x, b.y]]);
    }
    if (near !== null && !stands.has(near)) near = null;
    move(softly ? GLIDE : 0, now);
    paintNow();
  }

  // ------------------------------------------------------------------------------------------------------ pictures
  /** `turns`: to another group. */
  function move(ms: number, now = performance.now(), turns = trip?.turns ?? false) {
    if (ms && !calm()) trip = { from: { ...view }, since: now, ms, turns };
    else {
      trip = null;
      view = goal();
    }
    for (const s of stands.values())
      s.dim.to = near !== null && s.id !== near ? 0.5 : s.group?.state === "still" ? 0.55 : 0;
    run();
  }

  let clock = 0;
  /** How much of it went by since the last picture. */
  let beat = 0;
  let frame = 0;
  let last = 0;
  let drawn = 0;
  let visible = true;
  const awake = () => visible && !document.hidden && width > 0;

  /** One moment further. Returns whether something is on its way. */
  function step(now: number, dt: number): boolean {
    let busy = false;
    if (trip) {
      const t = min(1, (now - trip.since) / trip.ms);
      const to = goal();
      const k = ease(max(0, t));
      const { from } = trip;
      view = { u: from.u + (to.u - from.u) * k, v: from.v + (to.v - from.v) * k, px: from.px + (to.px - from.px) * k };
      if (t >= 1) trip = null;
      busy = true;
    }
    // (what was moved runs to its new place on the same curve as the view)
    let left = 0;
    if (glide) {
      const t = min(1, (now - glide.since) / GLIDE);
      const [a, b] = [1 - ease(max(0, t)), 1 - ease(max(0, min(1, t - (dt * 1000) / GLIDE)))];
      left = b > 1e-6 ? a / b : 0;
      if (t >= 1) glide = null;
      busy = true;
    }
    for (const [id, s] of stands) {
      s.dx *= left;
      s.dy *= left;
      for (const d of s.seats) {
        d.dx *= left;
        d.dy *= left;
      }
      s.over.to = Number([pointed.id, marked].includes(shared(s)));
      for (const x of [s.seen, s.dim, ...s.tone]) busy = x.step(dt, 7) || busy;
      busy = s.over.step(dt, 14) || busy;
      if (!s.seen.value && !s.seen.to) stands.delete(id);
    }
    for (const [name, b] of bodies) {
      b.past.to = b.steps.length && covers(b) ? 0.08 : 1;
      busy = b.past.step(dt, 14) || busy;
      busy = b.seen.step(dt, 8) || busy;
      if (!b.seen.value && !b.seen.to) {
        bodies.delete(name);
        continue;
      }
      const s = b.steps[0];
      if (!s) {
        if (b.at && b.seen.to) {
          const h = home(b);
          [b.x, b.y] = [h.x, h.y];
          b.a = turned(b.a, h.a, dt);
        }
        continue;
      }
      busy = true;
      if (s.way) {
        const rest = max(0, s.long - s.gone);
        const pace = max(SPEED, min(2.5, s.long / 6));
        b.speed = min(pace, b.speed + START * dt, Math.sqrt(2 * START * rest) + 0.12);
        s.gone += b.speed * dt;
        b.walked += b.speed * dt;
        along(b, s, dt);
      } else {
        b.speed = 0;
        s.gone += dt;
        b.a = turned(b.a, s.face ?? b.a, dt);
        if (s.gone >= s.dur!) b.steps.shift();
        if (!b.steps.length) b.until = clock + SETTLES;
      }
    }
    const taken = new Map<Desk, Body>();
    for (const b of bodies.values()) if (b.at && b.seen.to) taken.set(seatOf(b)!, b);
    for (const s of stands.values())
      for (const d of s.seats) {
        const b = taken.get(d);
        const [x, y] = [s.x + s.dx + d.x, s.y + s.dy + d.y];
        if (b && works(b)) d.page += 0.8 * beat;
        const here = !!b && hypot(b.x - x, b.y - y) < 0.7;
        d.out.to = Number(here && (upright(b) || b.steps.length > 0));
        d.lit.to = Number(here && !b.steps.length);
        busy = d.out.step(dt, 7) || busy;
        busy = d.lit.step(dt, 5) || busy;
      }
    return busy;
  }
  function turned(a: number, to: number, dt: number) {
    const d = Math.atan2(Math.sin(to - a), Math.cos(to - a));
    return abs(d) < 0.004 ? to : a + d * (1 - Math.exp(-TURN * dt));
  }
  function along(b: Body, s: Step, dt: number) {
    let rest = s.gone;
    const way = s.way!;
    for (let i = 1; i < way.length; i++) {
      const [p, q] = [way[i - 1], way[i]];
      const l = hypot(q[0] - p[0], q[1] - p[1]);
      if (l && (rest < l || i === way.length - 1)) {
        const k = min(1, rest / l);
        [b.x, b.y] = [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
        b.a = turned(b.a, Math.atan2(q[0] - p[0], p[1] - q[1]), dt);
        if (k >= 1) b.steps.shift();
        return;
      }
      rest -= l;
    }
    b.steps.shift();
  }

  /** Whether something so wide around a place is in the picture. */
  const inside = (x: number, y: number, r: number) => {
    const p = onScreen(x, y);
    const far = r / view.px;
    return p.x > -far && p.x < width + far && p.y > -far && p.y < height + 2 * far;
  };
  /** Somebody in the picture who moves. */
  let alive = false;

  function draw() {
    alive = false;
    if (!stage) return;
    for (const s of stands.values()) {
      const [x, y] = middle(s);
      const { pod } = s;
      if (!inside(x, y, pod.hx + pod.hy)) continue;
      const lift = s.over.value * (theme === "dark" ? 0.05 : 0.4);
      const [seen, dim] = [s.seen.value, s.dim.value];
      stage.patch(x, y, pod.hx, pod.hy, mix(s.tone.map((c) => c.value) as unknown as Rgb, [1, 1, 1], lift), seen);
      const dark = seen * (1 - 0.75 * dim);
      for (const [i, j, w, d, k] of pod.spots) stage.spot(x + i, y + j, w, d, k * dark);
      for (const t of pod.things) stage.thing(t.shape, x + t.x, y + t.y, t.a, seen, dim);
      s.seats.forEach((d) => {
        if (d.on !== "desk") return;
        const at = { x: x + d.x + d.dx, y: y + d.y + d.dy, a: d.a };
        // (a desk nobody sits at is a little fainter than the others)
        const faint = max(dim, 0.3 * (1 - d.lit.value) * (1 - d.out.value));
        stage!.thing("desk", at.x, at.y, at.a, seen, faint, d.lit.value, Math.floor(d.page) % 512);
        const chair = local(at, 0, 0.46 * d.out.value);
        stage!.thing("chair", chair[0], chair[1], at.a, seen, faint);
        const under = local(at, 0, -0.5);
        stage!.spot(under[0], under[1], 1.6, 0.95, 0.24 * dark);
        stage!.spot(chair[0], chair[1], 0.95, 0.9, 0.24 * dark);
      });
    }
    let big = 0;
    for (const b of bodies.values()) if (b.life?.big) big++;
    for (const b of bodies.values()) {
      if (!inside(b.x, b.y, 1.6)) continue;
      const s = seatOf(b);
      const { figure, name } = b.who;
      b.life ??= new Life(name, stage.build(figure));
      const walks = !!b.steps[0]?.way;
      const mine = b.life.big;
      const others = big - Number(mine);
      const what = b.steps[0]?.clip ?? clip(b);
      const moves = b.steps.length > 0 || works(b) || clock < b.until;
      if (moves && calm()) {
        // (without motion the new pose is there at once)
        for (let i = 0; i < 20 && clock < b.until; i++) b.life.at(what, (b.time += 0.1), others > 0);
        b.until = 0;
      } else if (moves || (b.life.pose[P.eyes] < 0.9 && clock < b.until + 0.6)) {
        b.time += beat;
        alive = true;
      }
      const pose = b.life.at(what, b.time, others > 0, walks ? b.walked : null, b.speed / SPEED);
      big = others + Number(b.life.big);
      const dim = b.at?.dim.value ?? 0;
      // (somebody on their way is nobody's)
      b.dim += ((b.steps.length ? 0 : dim * 0.8) - b.dim) * 0.2;
      let desk = null;
      if (s?.on === "desk" && b.at) {
        const [x, y] = middle(b.at);
        desk = { x: x + s.x + s.dx, y: y + s.y + s.dy, a: s.a, drink: b.seed % 4 };
      }
      stage.person(figure, pose, b.x, b.y, b.a, b.seen.value, b.dim, pose[P.headset] > 0.3, desk, b.past.value);
      if (b.steps.length || s?.on === "feet") stage.spot(b.x, b.y, 0.66, 0.6, 0.42 * b.seen.value * b.past.value);
    }
    stage.draw(view.u, view.v, 1 / view.px, width, height);
  }

  const gaps: number[] = [];
  let rate = 1000 / 60;
  /** How often in a row the pictures came too slowly. */
  let heavy = 0;
  function run() {
    if (!frame && awake() && given) frame = requestAnimationFrame(tick);
  }
  let settled = false;
  function tick(at: number) {
    frame = 0;
    if (!awake()) return;
    const gap = at - last;
    if (last && gap < 300 && document.hasFocus() && gaps.push(gap) >= 20) {
      rate = gaps.splice(0).sort((a, b) => a - b)[10];
      heavy = rate > 45 ? heavy + 1 : 0;
      if (heavy > 2) [slow, heavy] = [at + 300_000, 0];
    }
    last = at;
    // (whoever only breathes does so in fewer pictures; anything on its way gets all of them)
    const every = settled && !trip && !glide ? 1000 / (document.hasFocus() ? FRONT : BEHIND) : 0;
    if (at - drawn < every - rate / 2) {
      frame = requestAnimationFrame(tick);
      return;
    }
    // (without motion everything is where it belongs in one step)
    const dt = calm() ? 10 : min(0.1, (at - drawn) / 1000);
    drawn = at;
    beat = calm() ? 0 : dt;
    clock += beat;
    const was = `${view.u} ${view.v} ${view.px} ${!!glide}`;
    settled = !step(at, dt);
    draw();
    if (was !== `${view.u} ${view.v} ${view.px} ${!!glide}` || glide || !settled) tell();
    if (!settled || (alive && beat)) run();
  }
  /** Draws now, between two pictures: after a new size the canvas would be empty until the next. */
  function paintNow() {
    if (!given || !width) return;
    beat = 0;
    step(performance.now(), 0);
    draw();
    tell();
    settled = false;
    run();
  }

  // ------------------------------------------------------------------------------------------------------- pointer
  const shared = (s: Stand) => (isCorner(s.id) ? FREE : s.id);
  function hit(x: number, y: number): { id: string | null; name: string | null } {
    let best: Body | null = null;
    let front = -Infinity;
    for (const b of bodies.values()) {
      const p = onScreen(b.x, b.y);
      const high = (upright(b) ? 1.42 : 1.16) * 0.86;
      if (abs(x - p.x) > 0.25 / view.px || y > p.y + 0.12 / view.px || y < p.y - high / view.px) continue;
      if (p.y > front) [best, front] = [b, p.y];
    }
    if (best) return { id: best.steps.length || !best.at ? null : shared(best.at), name: best.who.name };
    const [u, v] = [view.u + (x - width / 2) * view.px, view.v - (y - height / 2) * view.px];
    for (const z of [0, 0.5]) {
      const [gx, gy] = ground(u, v - z * 0.857);
      for (const s of stands.values()) {
        const [mx, my] = middle(s);
        if (s.seen.to && abs(gx - mx) < s.pod.hx && abs(gy - my) < s.pod.hy) return { id: shared(s), name: null };
      }
    }
    return { id: null, name: null };
  }
  const place = (e: MouseEvent): [number, number] => {
    const r = host.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  let marked: string | null = null;
  function point(to: typeof pointed) {
    if (to.id === pointed.id && to.name === pointed.name) return;
    pointed = to;
    host.style.cursor = to.id !== null || to.name !== null ? "pointer" : "";
    calls.onHover(to.id, to.name);
    settled = false;
    run();
  }
  const canSlide = () => near === null && !!layout && layout.width > width + 1;
  function slide(to: number) {
    const next = max(0, min((layout?.width ?? 0) - width, to));
    if (next === slid) return false;
    slid = next;
    return true;
  }
  /** The column nearest to there. */
  const nearest = (to: number) =>
    (layout?.stops ?? [0]).reduce((best, s) => (abs(s - to) < abs(best - to) ? s : best), 0);
  const stopBefore = (to: number) => layout!.stops.filter((s) => s <= to).pop();
  /** After it was moved by hand: on to the next column in that direction. */
  function rest(from: number) {
    const by = slid - from;
    if (!canSlide() || !by) return;
    const next = by > 0 ? layout!.stops.find((s) => s >= slid) : stopBefore(slid);
    if (slide(abs(by) < 12 ? nearest(slid) : (next ?? slid))) move(240);
  }
  let dragged = false;
  const on = { signal: over.signal };
  host.addEventListener(
    "pointerdown",
    (e) => {
      dragged = false;
      if (e.button === 0 && canSlide()) drag = { x: e.clientX, from: slid, on: false };
    },
    on,
  );
  host.addEventListener(
    "pointermove",
    (e) => {
      if (drag) {
        if (!drag.on && abs(e.clientX - drag.x) > 5) {
          drag.on = dragged = true;
          host.setPointerCapture(e.pointerId);
          point({ id: null, name: null });
        }
        if (drag.on && slide(drag.from + drag.x - e.clientX)) move(0);
        if (drag.on) return void moved();
      }
      point(hit(...place(e)));
    },
    on,
  );
  for (const end of ["pointerup", "pointercancel"] as const)
    host.addEventListener(
      end,
      () => {
        const was = drag;
        drag = null;
        if (was?.on) rest(was.from);
      },
      on,
    );
  host.addEventListener("pointerleave", () => point({ id: null, name: null }), on);
  host.addEventListener(
    "click",
    (e) => {
      if (dragged) return e.preventDefault();
      if (e.target !== host && e.target !== canvas) return;
      const at = hit(...place(e));
      if (at.name !== null) calls.onPerson(at.name);
      else if (at.id === FREE) calls.onFree();
      else if (at.id !== null && at.id !== LEAD) calls.onGroup(at.id);
      if (at.name !== null || at.id !== null) e.preventDefault();
    },
    on,
  );
  let turning: { from: number; timer: ReturnType<typeof setTimeout> } | null = null;
  const wheel = (e: WheelEvent) => {
    if (!canSlide() || e.ctrlKey) return;
    const by = abs(e.deltaX) > abs(e.deltaY) ? e.deltaX : e.deltaY;
    const from = turning?.from ?? slid;
    if (!slide(slid + by * (e.deltaMode ? 24 : 1))) return;
    e.preventDefault();
    clearTimeout(turning?.timer);
    const timer = setTimeout(() => {
      turning = null;
      rest(from);
    }, RESTS);
    turning = { from, timer };
    trip = null;
    view = goal();
    moved();
  };
  for (const el of [host, calls.words]) el?.addEventListener("wheel", wheel, { ...on, passive: false });
  /** The view was moved by hand: the words go along with the next picture. */
  let telling = false;
  function moved() {
    settled = false;
    run();
    if (telling) return;
    telling = true;
    requestAnimationFrame(() => {
      telling = false;
      tell();
    });
  }

  // ---------------------------------------------------------------------------------------------------------- box
  const sized = new ResizeObserver(() => {
    const [w, h] = [host.clientWidth, host.clientHeight];
    if (w === width && h === height) return;
    const [rows, firstTime] = [layout?.lanes.length, !width];
    [width, height] = [w, h];
    if (!w || !h) return;
    stage?.size(w, h, min(2, devicePixelRatio));
    // (while the band is drawn larger everything grows with it; other rows are a move)
    const old = layout?.scale;
    arrange(false);
    if (rows !== undefined && (rows !== layout?.lanes.length || old !== layout?.scale))
      for (const b of bodies.values()) settle(b);
    else if (firstTime) for (const b of bodies.values()) settle(b);
    // (on its way to a group: goes on, from the same place on the screen)
    if (!trip) view = goal();
    paintNow();
  });
  sized.observe(host);
  const watched = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    run();
  });
  watched.observe(host);
  document.addEventListener("visibilitychange", run, on);
  addEventListener("focus", run, on);
  still.addEventListener("change", run, on);
  const motion = new MutationObserver(run);
  motion.observe(document.documentElement, { attributeFilter: ["data-motion"] });

  colours();
  void (async () => {
    try {
      const all = await (kit ??= loadKit(calls.people));
      if (over.signal.aborted) return;
      stage = new Stage(canvas, all);
      colours();
      if (width) stage.size(width, height, min(2, devicePixelRatio));
      await stage.ready();
      if (over.signal.aborted) return;
      paintNow();
      canvas.style.opacity = "1";
    } catch (e) {
      console.error("the floor cannot be drawn", e);
      calls.onFail?.();
    }
  })();

  return {
    set,
    look(id, { from, ms = 320 } = {}) {
      const turns = id !== near;
      near = id;
      if (from) {
        // the same picture, seen from the box as it is now
        const to = host.getBoundingClientRect();
        view.u += (to.left + to.width / 2 - from.left - from.width / 2) * view.px;
        view.v -= (to.top + to.height / 2 - from.top - from.height / 2) * view.px;
        if (to.width !== width || to.height !== height) {
          [width, height] = [host.clientWidth, host.clientHeight];
          stage?.size(width, height, min(2, devicePixelRatio));
          arrange(false);
        }
      }
      if (!given) return;
      move(ms, undefined, turns);
      paintNow();
    },
    side(to) {
      if (!canSlide()) return;
      // (what was cut off, or just beyond the side, comes in first)
      const page = width - 2 * ARROW;
      const { stops } = layout!;
      const next =
        to > 0
          ? max(stops.find((s) => s > slid + 1) ?? slid, stopBefore(slid + page + 12)!)
          : min(
              stopBefore(slid - 2) ?? 0,
              stops.find((s) => s >= slid - page - 12)!,
            );
      if (slide(next)) move(360);
    },
    theme(to) {
      theme = to;
      colours();
      for (const s of stands.values()) s.tone.forEach((c) => c.jump());
      paintNow();
    },
    hover(id) {
      marked = id;
      settled = false;
      run();
    },
    stop() {
      over.abort();
      clearTimeout(turning?.timer);
      cancelAnimationFrame(frame);
      sized.disconnect();
      watched.disconnect();
      motion.disconnect();
      stage?.close();
      canvas.remove();
    },
  };
}
