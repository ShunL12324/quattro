// The office floor: rows of desks with everybody at their own, seen from above. The page says who does what; the floor
// moves people there, and tells the page where everything is, so that the page can write its words over it.
import { type Act } from "../live/acts";
import { loadKit } from "../live/figures";
import { callClip, Life, PICK, PUT } from "../live/life";
import { P } from "../live/poses";
import { type Corner, DEEP, ground, PITCH, type Plan, planOf, ROW, type Seat, seat, seen, type Spot } from "./plan";
import { type Rgb, Stage } from "./scene";
import { type Shape } from "./things";
import { type Block as Solid, round, smooth } from "./way";

export type State = "work" | "ask" | "failed" | "still";
export type Does = "type" | "read" | "watch" | "talk" | "ask" | "stuck" | "wait" | "free";
export interface Group {
  id: string;
  state: State;
}
export interface Person {
  name: string;
  figure: string;
  /** The group they work in; null for whoever is in none. */
  at: string | null;
  does: Does;
  lead?: boolean;
}
export interface FloorState {
  /** The most urgent first. */
  groups: Group[];
  people: Person[];
}
/** Where a group's desks are, in px of the host. */
export interface GroupPlace {
  id: string;
  left: number;
  right: number;
  /** Over the heads of all of them, and below their desks. */
  top: number;
  bottom: number;
  shown: number;
}
/** Where somebody is: over the middle of their head. */
export interface PersonPlace {
  name: string;
  x: number;
  y: number;
  shown: number;
  walks: boolean;
  /** Where the floor is free under somebody whose back is seen; their word is there, not over who sits opposite. */
  under: number | null;
}
export interface View {
  scale: number;
  /** Whether the floor goes on beyond a side. */
  left: boolean;
  right: boolean;
}
export interface Calls {
  theme: "dark" | "light";
  /** Where the file of the figures is, if not beside the app. */
  people?: string;
  /** Where the page writes, over the host: the wheel turns the floor there too. */
  words?: HTMLElement | null;
  onGroup(id: string): void;
  onPerson(name: string): void;
  onHover(id: string | null, name: string | null): void;
  /** There is no graphics card to speak of: nothing will be seen here, the places are still told. */
  onFail?(): void;
  /** Whenever something is somewhere else. */
  onPlace(groups: GroupPlace[], people: PersonPlace[], view: View): void;
}
export interface Floor {
  set(state: FloorState): void;
  /** Goes to a group's desks, or back to the whole floor. `from`: where the host was on the screen until now. */
  look(id: string | null, how?: { from?: DOMRect; ms?: number }): void;
  /** Something that has just happened: a call between people, or work taken to somebody. */
  act(act: Act): void;
  /** On to what is beyond a side. */
  side(to: -1 | 1): void;
  theme(to: "dark" | "light"): void;
  stop(): void;
}

/** Units a second, how soon somebody is that fast, and how quickly they turn. */
const [SPEED, START, TURN] = [1.25, 3.2, 11];
/** So many walk at a time; the others are there at once. */
const WALKERS = 8;
/** Pictures a second for the people's own small movement: while the window is in front, and behind others. */
const [FRONT, BEHIND] = [30, 10];
const GLIDE = 520;
/** Until a new pose has come to rest (s). */
const SETTLES = 1.8;
/** So long is a call (s), and so many are in one. */
const [CALL, CALLERS] = [7, 4];
/** Whoever is free goes for a coffee: one of them every so often (ms), and stays so long (s). */
const [THIRST, DRINKS] = [24_000, 7];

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
  /** How far the chair is pulled out, and whether its screen and lamp are on. */
  out: Soft;
  lit: Soft;
  /** How faint it is: nobody's desk more than that of somebody who is free. */
  dim: Soft;
  /** How far the page on the screen has gone. */
  page: number;
  /** The floor under it, for the desks of a group that needs a look. */
  tone: [Soft, Soft, Soft];
  mark: Soft;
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
  at: Desk | null;
  x: number;
  y: number;
  a: number;
  walked: number;
  speed: number;
  steps: Step[];
  seen: Soft;
  dim: number;
  /** Their own time: it stands still for whoever is not at work, after the last movement has run out. */
  time: number;
  until: number;
  /** On a call from then to then, one of so many. */
  call: { from: number; to: number; first: boolean; set: boolean } | null;
  /** At or on the way to this place at the coffee machine. */
  coffee: number | null;
}

const { min, max, abs, hypot } = Math;
const hash = (name: string) => [...name].reduce((h, c) => (Math.imul(h, 31) + c.codePointAt(0)!) >>> 0, 5);
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2);
const local = (s: { x: number; y: number; a: number }, x: number, y: number): Spot => [
  s.x + x * Math.cos(s.a) - y * Math.sin(s.a),
  s.y + x * Math.sin(s.a) + y * Math.cos(s.a),
];
const mix = (a: Rgb, b: Rgb, k: number): Rgb => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * k) as unknown as Rgb;

/** What stands in place of a block of desks, around its middle; the last two of `spots` are how long and deep. */
const CORNERS: Record<Corner, { things: [Shape, number, number, number][]; solid: [number, number, number, number] }> =
  {
    coffee: {
      things: [
        ["coffee", -0.35, 0.62, 0],
        ["plant", 1.05, 0.66, 0],
        ["table", 0.95, -0.55, 0],
      ],
      solid: [0, 0.62, 1.35, 0.4],
    },
    talk: {
      things: [
        ["board", 0, 0.95, 0],
        ["meeting", 0, -0.15, 0],
        ["chair", -0.62, -0.82, Math.PI],
        ["chair", 0.42, -0.86, Math.PI * 0.94],
        ["chair", -0.5, 0.42, 0.1],
        ["chair", 0.6, 0.4, -0.16],
      ],
      solid: [0, 0, 1.3, 1.1],
    },
    green: {
      things: [
        ["shelf", -0.75, 0.3, 0],
        ["shelf", 0.75, 0.3, 0],
        ["plant", -1.75, 0.25, 0],
        ["armchair", -0.55, -0.75, Math.PI * 0.9],
        ["table", 0.35, -0.8, 0],
        ["plant", 1.8, 0.3, 1],
      ],
      solid: [0, 0.1, 1.9, 1],
    },
  };
const SHADE: Partial<Record<Shape, [number, number, number]>> = {
  coffee: [2.2, 1, 0.26],
  shelf: [1.8, 0.8, 0.26],
  plant: [0.55, 0.5, 0.3],
  table: [1.05, 1.05, 0.2],
  meeting: [2.7, 1.5, 0.24],
  armchair: [1.3, 1.2, 0.26],
  chair: [0.95, 0.9, 0.24],
  board: [2, 0.6, 0.2],
};
/** Where one stands at the coffee: place, and turned by this. */
const AT_COFFEE = [
  [-0.75, -0.2, Math.PI * 0.45],
  [0.05, -0.22, -Math.PI * 0.38],
] as const;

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
  let plan: Plan | null = null;
  let state: FloorState | null = null;
  let near: string | null = null;
  let pointed: { id: string | null; name: string | null } = { id: null, name: null };
  /** How far the view is moved to the side, in units. */
  let slid = 0;
  let drag: { x: number; from: number; on: boolean } | null = null;
  const desks = new Map<string, Desk>();
  const bodies = new Map<string, Body>();
  const states = new Map<string, State>();
  /** What is seen: the middle and the length of a px. */
  let view = { u: 0, v: 0, px: 1 / 60 };
  let trip: { from: typeof view; since: number; ms: number } | null = null;
  let paint = { floor: [0, 0, 0] as Rgb, work: [0, 0, 0] as Rgb, ask: [0, 0, 0] as Rgb, failed: [0, 0, 0] as Rgb };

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
    // (the floor is the page itself; only what stands on it shows. Colour is for what needs somebody)
    const patch = page;
    paint = {
      floor: patch,
      work: mix(patch, ink, 0.05),
      ask: mix(patch, dark ? [0.86, 0.6, 0.2] : [0.96, 0.7, 0.24], dark ? 0.24 : 0.3),
      failed: mix(patch, dark ? [0.86, 0.3, 0.27] : [0.93, 0.36, 0.32], dark ? 0.26 : 0.26),
    };
    stage?.dress([...ink, 0], patch, dark ? 1.5 : 1, dark ? "#a9c6ea" : "#cfe0f3");
    for (const d of desks.values()) tint(d);
  }
  function tint(d: Desk) {
    const group = sitsAt.get(d.key)?.who.at ?? null;
    const is = group === null ? undefined : states.get(group);
    const to = is === "ask" ? paint.ask : is === "failed" ? paint.failed : is ? paint.work : paint.floor;
    d.mark.to = Number(is !== undefined);
    // (what comes is of its colour at once, what goes keeps it)
    if (is) d.tone.forEach((c, i) => (c.to = to[i]));
    if (!d.mark.value) d.tone.forEach((c) => c.jump());
  }

  // -------------------------------------------------------------------------------------------------------- layout
  /** Who has which desk. */
  const sitsAt = new Map<string, Body>();

  /** Puts everybody at a desk in a box of this size. `softly`: they walk there. */
  function arrange(softly: boolean) {
    if (!width || !height || !state) return;
    plan = planOf(state.people.length, width, height);
    slid = max(-plan.far, min(plan.far, slid));
    const wanted = new Set(plan.seats.map((s) => s.key));
    for (const key of desks.keys()) if (!wanted.has(key)) desks.delete(key);
    for (const s of plan.seats) {
      const d = desks.get(s.key);
      // (the rows stand otherwise now: nobody walks through that)
      if (d && Math.hypot(d.x - s.x, d.y - s.y) > 0.01) softly = false;
      const soft = () => new Soft(0);
      if (d) Object.assign(d, s);
      else
        desks.set(s.key, {
          ...{ ...s, page: (hash(s.key) % 90) / 7 },
          ...{ out: soft(), lit: soft(), dim: new Soft(0.5), mark: soft(), tone: [soft(), soft(), soft()] },
        });
    }

    const before = new Map([...bodies].flatMap(([name, b]) => (b.at ? [[name, b.at.key] as const] : [])));
    const from = new Map([...bodies].map(([name, b]) => [name, b.at && !b.steps.length ? out(b.at) : null]));
    const names = (id: string | null) => state!.people.filter((p) => p.at === id);
    const known = state.groups.filter((g) => names(g.id).length);
    const alone = state.people
      .filter((p) => !known.some((g) => g.id === p.at))
      .sort((a, b) => Number(!!b.lead) - Number(!!a.lead));
    const places = seat(
      plan.seats,
      known.map((g) => names(g.id).map((p) => p.name)),
      alone.map((p) => p.name),
      before,
    );
    sitsAt.clear();
    let walkers = [...bodies.values()].filter((b) => b.steps.length).length;
    for (const p of state.people) {
      const b = bodies.get(p.name)!;
      const at = desks.get(places.get(p.name)!.key)!;
      const [fresh, moved] = [!b.at, b.at !== at];
      b.at = at;
      sitsAt.set(at.key, b);
      if (fresh || !softly) settle(b);
      else if (moved && (b.steps.length || walkers < WALKERS)) {
        if (!b.steps.length) walkers++;
        walk(b, from.get(p.name) ?? [[b.x, b.y]]);
      } else if (moved) settle(b);
    }
    for (const d of desks.values()) tint(d);
  }
  /** What is to be seen: all of it, or as much as fits around the desks of the open thread. */
  function goal(): typeof view {
    const [k, far] = [plan?.scale ?? 60, plan?.far ?? 0];
    const mine = near === null || !far ? [] : [...sitsAt.values()].filter((b) => b.who.at === near).map((b) => b.at!.x);
    const u = mine.length ? (max(...mine) + min(...mine)) / 2 : slid;
    return { u: max(-far, min(far, u)), v: plan?.v ?? 0, px: 1 / k };
  }
  const screen = (u: number, v: number) => ({
    x: width / 2 + (u - view.u) / view.px,
    y: height / 2 - (v - view.v) / view.px,
  });
  const onScreen = (x: number, y: number, z = 0) => screen(...seen(x, y, z));

  function tell() {
    const k = 1 / view.px;
    const inside = (x: number) => max(0, min(1, (min(x, width - x) - 14) / 30));
    const people: PersonPlace[] = [];
    const groups = new Map<string, GroupPlace>();
    for (const b of bodies.values()) {
      if (!b.seen.to) continue;
      const p = onScreen(b.x, b.y, upright(b) ? 1.5 : 1.22);
      const under = b.at?.side === 1 && !b.steps.length ? onScreen(b.x, b.y).y + 0.34 * k : null;
      people.push({
        name: b.who.name,
        x: p.x,
        y: p.y,
        shown: inside(p.x) * b.seen.value,
        walks: b.steps.length > 0,
        under,
      });
      if (b.who.at === null || !b.at) continue;
      const head = onScreen(b.at.x, b.at.y, 1.22);
      const foot = onScreen(b.at.x, b.at.y).y + 0.36 * k;
      const g = groups.get(b.who.at);
      const mine = {
        id: b.who.at,
        left: head.x - 0.6 * k,
        right: head.x + 0.6 * k,
        top: head.y,
        bottom: foot,
        shown: 1,
      };
      if (!g) groups.set(b.who.at, mine);
      else
        Object.assign(g, {
          left: min(g.left, mine.left),
          right: max(g.right, mine.right),
          top: min(g.top, mine.top),
          bottom: max(g.bottom, mine.bottom),
        });
    }
    for (const g of groups.values()) g.shown = inside(max(g.left + 40, min(g.right - 40, width / 2)));
    const far = near === null ? (plan?.far ?? 0) : 0;
    calls.onPlace([...groups.values()], people, { scale: k, left: slid > -far + 0.05, right: slid < far - 0.05 });
  }

  // -------------------------------------------------------------------------------------------------------- people
  /** Whose hands and screens move. */
  const works = (b: Body) => /type|read|watch|talk/.test(b.who.does);
  const upright = (b: Body) => b.steps.length > 0 || /ask|wait/.test(b.who.does);
  function clip(b: Body) {
    const { does } = b.who;
    if (b.call) {
      const { from, to, first, set } = b.call;
      const thing = set ? "headset" : "phone";
      if (clock < from + PICK) return `${thing} ${set ? "on" : "up"}`;
      if (clock > to - PUT) return `${thing} ${set ? "off" : "down"}`;
      const speaks = Math.floor((clock - from - PICK) / 2.4) % 2 === Number(!first);
      return callClip(set, speaks, ((b.seed % 3) - 1) as -1 | 0 | 1);
    }
    if (does === "free") return "idle";
    if (does !== "talk") return does;
    return callClip(true, Math.floor((b.time + (b.seed % 7)) / 3.1) % 2 === 0, ((b.seed % 3) - 1) as -1 | 0 | 1);
  }
  /** From a desk to the free floor between the rows: [the place, …, outside]. */
  function out(d: Desk): Spot[] {
    const [x, y] = local(d, 0.6, 0.12);
    const middle = d.y + (d.side ? ROW : -ROW);
    return [
      [d.x, d.y],
      [x, y],
      [x, middle + (d.side ? -1 : 1) * (DEEP + 0.2)],
    ];
  }
  const solids = (): Solid[] => [
    ...(plan?.blocks ?? []).map(({ x, y, long, rows }) => ({
      ...{ x, y: rows === 2 ? y : y + DEEP / 2, hx: (long * PITCH) / 2 + 0.04, hy: (rows * DEEP) / 2 + 0.04 },
    })),
    ...(plan?.corners ?? []).map((c) => {
      const [x, y, hx, hy] = CORNERS[c.is].solid;
      return { x: c.x + x, y: c.y + y, hx, hy };
    }),
  ];
  function walk(b: Body, from: Spot[]) {
    const to = out(b.at!).reverse();
    const step = way([...from], to);
    b.steps = [
      { clip: "about", dur: 0.4, gone: 0, long: 0 },
      step,
      { clip: "about", dur: 0.35, face: b.at!.a, gone: 0, long: 0 },
    ];
  }
  function way(from: Spot[], to: Spot[]): Step {
    const all = smooth([...from, ...round(from[from.length - 1], to[0], solids()).slice(1, -1), ...to]);
    const long = all.reduce((n, p, i) => (i ? n + hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) : 0), 0);
    return { clip: "walk", way: all, gone: 0, long };
  }
  const stays = (clip: string, dur: number, face?: number): Step => ({ clip, dur, face, gone: 0, long: 0 });
  /** Takes work to somebody's desk and comes back. */
  function hand(b: Body, to: Body) {
    const [desk, there] = [out(b.at!), out(to.at!).slice(1)];
    const place = there[0];
    b.steps = [
      stays("about", 0.4),
      { ...way(desk, [...there].reverse()), clip: "carry" },
      stays("submit", 2.4, Math.atan2(to.at!.x - place[0], place[1] - to.at!.y)),
      way(there, [...desk].reverse()),
      stays("about", 0.35, b.at!.a),
    ];
  }
  function coffee(b: Body, n: number) {
    const bar = plan!.corners.find((x) => x.is === "coffee")!;
    const [x, y, face] = AT_COFFEE[n];
    const [desk, before, at]: [Spot[], Spot, Spot] = [out(b.at!), [bar.x + x, bar.y - 1.5], [bar.x + x, bar.y + y]];
    b.coffee = n;
    b.steps = [
      stays("about", 0.4),
      way(desk, [before, at]),
      stays("rest", DRINKS + (b.seed % 5), face),
      way([at, before], [...desk].reverse()),
      stays("about", 0.35, b.at!.a),
    ];
  }
  /** Now and then somebody who is free goes for a coffee; a floor nobody sees or without motion stays as it is. */
  const thirst = setInterval(() => {
    if (!awake() || calm() || !document.hasFocus() || !plan?.corners.some((b) => b.is === "coffee")) return;
    const taken = [...bodies.values()].map((b) => b.coffee);
    const n = AT_COFFEE.findIndex((_, i) => !taken.includes(i));
    const can = [...bodies.values()].filter(
      (b) => b.at && !b.steps.length && !b.call && b.who.does === "free" && !b.who.lead,
    );
    if (n < 0 || !can.length) return;
    coffee(can[Math.floor(Math.random() * can.length)], n);
    run();
  }, THIRST);

  function act({ what, who, to }: Act) {
    if (!state || !awake() || calm()) return;
    const here = (name: string) => {
      const b = bodies.get(name);
      return b?.at && !b.steps.length && !b.call ? b : null;
    };
    const one = here(who);
    if (!one) return;
    if (what === "hand") {
      const other = bodies.get(to[0]);
      if (other?.at && other !== one) hand(one, other);
    } else {
      const all = [one, ...to.map(here).filter((b) => b !== null)].slice(0, CALLERS);
      if (all.length < 2) return;
      all.forEach((b, i) => {
        const from = clock + i * 0.5;
        b.call = { from, to: from + CALL, first: !i, set: all.length > 2 };
      });
    }
    settled = false;
    run();
  }
  /** Whoever has a question turns to the one who looks at the picture. */
  const faces = (b: Body, at: Desk) => (b.who.does === "ask" ? 0 : at.a);
  function settle(b: Body) {
    b.coffee = null;
    b.until = clock + SETTLES;
    b.steps = [];
    b.speed = 0;
    if (b.at) Object.assign(b, { x: b.at.x, y: b.at.y, a: faces(b, b.at) });
  }

  function set(next: FloorState) {
    const first = !state;
    state = next;
    const softly = !first && !calm() && awake();
    states.clear();
    for (const g of next.groups) states.set(g.id, g.state);
    const names = new Set(next.people.map((p) => p.name));
    for (const [name, b] of bodies)
      if (!names.has(name)) {
        b.seen.to = 0;
        b.at = null;
        if (!softly) bodies.delete(name);
      }
    for (const p of next.people) {
      const b = bodies.get(p.name);
      if (!b) {
        bodies.set(p.name, {
          ...{ who: p, life: null, seed: hash(p.name), at: null, x: 0, y: 0, a: 0, walked: 0, speed: 0, steps: [] },
          ...{ dim: 0, seen: new Soft(first ? 1 : 0, 1), time: hash(p.name) % 60, until: 0, call: null, coffee: null },
        });
        continue;
      }
      if (b.who.figure !== p.figure) b.life = null;
      if (b.who.does !== p.does) b.until = clock + SETTLES;
      b.who = p;
      // (there is work: back to the desk)
      if (b.coffee !== null && p.does !== "free" && b.at) {
        b.coffee = null;
        walk(b, [[b.x, b.y]]);
      }
      b.seen.to = 1;
    }
    arrange(softly);
    move(softly ? GLIDE : 0);
    paintNow();
  }

  // ------------------------------------------------------------------------------------------------------ pictures
  function move(ms: number, now = performance.now()) {
    if (ms && !calm()) trip = { from: { ...view }, since: now, ms };
    else {
      trip = null;
      view = goal();
    }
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
  const away = (b: Body | undefined) => near !== null && b?.who.at !== near;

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
    for (const [name, b] of bodies) {
      if (b.call && clock >= b.call.to) [b.call, b.until] = [null, clock + SETTLES];
      busy = b.seen.step(dt, 8) || busy;
      if (!b.seen.value && !b.seen.to) {
        bodies.delete(name);
        continue;
      }
      const s = b.steps[0];
      if (!s) {
        if (b.at) b.a = turned(b.a, faces(b, b.at), dt);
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
        if (!b.steps.length) [b.until, b.coffee] = [clock + SETTLES, null];
      }
    }
    for (const d of desks.values()) {
      const b = sitsAt.get(d.key);
      const here = !!b && hypot(b.x - d.x, b.y - d.y) < 0.7;
      const on = here && !b.steps.length && b.who.does !== "free";
      if (on && works(b)) d.page += 0.8 * beat;
      d.out.to = Number(here && upright(b));
      d.lit.to = Number(on);
      d.dim.to = max(b ? (b.who.does === "free" ? 0.34 : 0) : 0.72, away(b) ? 0.5 : 0);
      for (const x of [d.lit, d.dim, d.mark, ...d.tone]) busy = x.step(dt, 7) || busy;
      busy = d.out.step(dt, 7) || busy;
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
    const pale = near === null ? 0.3 : 0.5;
    for (const { x, y, long, rows } of plan?.blocks ?? [])
      for (let n = 0; n < long && rows === 2; n++) stage.thing("felt", x + (n - (long - 1) / 2) * PITCH, y, 0, 1, pale);
    for (const b of plan?.corners ?? [])
      for (const [shape, x, y, a] of CORNERS[b.is].things) {
        stage.thing(shape, b.x + x, b.y + y, a, 1, pale);
        const shade = SHADE[shape];
        if (shade) stage.spot(b.x + x, b.y + y, ...shade);
      }
    for (const d of desks.values()) {
      if (!inside(d.x, d.y, 1.6)) continue;
      const dim = d.dim.value;
      const dark = 1 - 0.6 * dim;
      if (d.mark.value) {
        // (from the middle of the block to behind the chair; next to each other they are one)
        const back = d.side ? -1 : 1;
        const tone = mix(
          d.tone.map((c) => c.value) as unknown as Rgb,
          paint.floor,
          near !== null && dim > 0.4 ? 0.6 : 0,
        );
        stage.patch(d.x, d.y - back * 0.16, PITCH / 2, 0.72, tone, d.mark.value);
      }
      stage.thing("desk", d.x, d.y, d.a, 1, dim, d.lit.value, Math.floor(d.page) % 512);
      const chair = local(d, 0, 0.46 * d.out.value);
      stage.thing("chair", chair[0], chair[1], d.a, 1, dim);
      const under = local(d, 0, -0.5);
      stage.spot(under[0], under[1], 1.6, 0.95, 0.24 * dark);
      stage.spot(chair[0], chair[1], 0.95, 0.9, 0.24 * dark);
    }
    let big = 0;
    for (const b of bodies.values()) if (b.life?.big) big++;
    for (const b of bodies.values()) {
      if (!inside(b.x, b.y, 1.6)) continue;
      const { figure, name } = b.who;
      b.life ??= new Life(name, stage.build(figure));
      const walks = !!b.steps[0]?.way;
      const mine = b.life.big;
      const others = big - Number(mine);
      const what = b.steps[0]?.clip ?? clip(b);
      const moves = b.steps.length > 0 || !!b.call || works(b) || clock < b.until;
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
      // (somebody on their way is nobody's)
      const dim = b.steps.length ? 0 : max(b.who.does === "free" && !b.call ? 0.28 : 0, away(b) ? 0.42 : 0);
      b.dim += (dim - b.dim) * 0.2;
      const desk = b.at && { x: b.at.x, y: b.at.y, a: b.at.a, drink: b.seed % 4 };
      stage.person(figure, pose, b.x, b.y, b.a, b.seen.value, b.dim, pose[P.headset] > 0.3, desk);
      if (b.steps.length) stage.spot(b.x, b.y, 0.66, 0.6, 0.42 * b.seen.value);
    }
    stage.draw(view.u, view.v, 1 / view.px, width, height);
  }

  const gaps: number[] = [];
  let rate = 1000 / 60;
  /** How often in a row the pictures came too slowly. */
  let heavy = 0;
  function run() {
    if (!frame && awake() && state) frame = requestAnimationFrame(tick);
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
    const every = settled && !trip ? 1000 / (document.hasFocus() ? FRONT : BEHIND) : 0;
    if (at - drawn < every - rate / 2) {
      frame = requestAnimationFrame(tick);
      return;
    }
    // (without motion everything is where it belongs in one step)
    const dt = calm() ? 10 : min(0.1, (at - drawn) / 1000);
    drawn = at;
    beat = calm() ? 0 : dt;
    clock += beat;
    const was = `${view.u} ${view.v} ${view.px}`;
    settled = !step(at, dt);
    draw();
    if (was !== `${view.u} ${view.v} ${view.px}` || !settled) tell();
    if (!settled || (alive && beat)) run();
  }
  /** Draws now, between two pictures: after a new size the canvas would be empty until the next. */
  function paintNow() {
    if (!state || !width) return;
    beat = 0;
    step(performance.now(), 0);
    draw();
    tell();
    settled = false;
    run();
  }

  // ------------------------------------------------------------------------------------------------------- pointer
  function hit(x: number, y: number): { id: string | null; name: string | null } {
    let best: Body | null = null;
    let front = -Infinity;
    for (const b of bodies.values()) {
      const p = onScreen(b.x, b.y);
      const high = (upright(b) ? 1.42 : 1.16) * 0.86;
      if (abs(x - p.x) > 0.25 / view.px || y > p.y + 0.12 / view.px || y < p.y - high / view.px) continue;
      if (p.y > front) [best, front] = [b, p.y];
    }
    if (best) return { id: best.who.at, name: best.who.name };
    const [u, v] = [view.u + (x - width / 2) * view.px, view.v - (y - height / 2) * view.px];
    for (const z of [0, 0.5]) {
      const [gx, gy] = ground(u, v - z * 0.857);
      for (const b of sitsAt.values()) {
        const { x: dx, y: dy, side } = b.at!;
        if (b.who.at !== null && abs(gx - dx) < PITCH / 2 && abs(gy - dy - (side ? 0.16 : -0.16)) < 0.72)
          return { id: b.who.at, name: null };
      }
    }
    return { id: null, name: null };
  }
  const place = (e: MouseEvent): [number, number] => {
    const r = host.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  function point(to: typeof pointed) {
    if (to.id === pointed.id && to.name === pointed.name) return;
    pointed = to;
    host.style.cursor = to.id !== null || to.name !== null ? "pointer" : "";
    calls.onHover(to.id, to.name);
  }
  const canSlide = () => near === null && !!plan?.far;
  function slide(to: number) {
    const next = max(-plan!.far, min(plan!.far, to));
    if (next === slid) return false;
    slid = next;
    return true;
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
        if (drag.on && slide(drag.from + (drag.x - e.clientX) * view.px)) move(0);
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
        drag = null;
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
      else if (at.id !== null) calls.onGroup(at.id);
      if (at.name !== null || at.id !== null) e.preventDefault();
    },
    on,
  );
  const wheel = (e: WheelEvent) => {
    if (!canSlide() || e.ctrlKey) return;
    const by = abs(e.deltaX) > abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!slide(slid + by * (e.deltaMode ? 24 : 1) * view.px)) return;
    e.preventDefault();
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
    [width, height] = [w, h];
    if (!w || !h) return;
    stage?.size(w, h, min(2, devicePixelRatio));
    arrange(false);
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
      if (!state) return;
      move(ms);
      paintNow();
    },
    act,
    side(to) {
      if (canSlide() && slide(slid + to * width * view.px * 0.7)) move(360);
    },
    theme(to) {
      theme = to;
      colours();
      for (const d of desks.values()) d.tone.forEach((c) => c.jump());
      paintNow();
    },
    stop() {
      over.abort();
      clearInterval(thirst);
      cancelAnimationFrame(frame);
      sized.disconnect();
      watched.disconnect();
      motion.disconnect();
      stage?.close();
      canvas.remove();
    },
  };
}
