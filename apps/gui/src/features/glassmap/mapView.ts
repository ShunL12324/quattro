// The map under the panel: it takes what is to be seen, stands somewhere on it, and puts words and glass there in the
// same moment. Moving the view goes past React: only places change, and they change for every picture of the screen.
import type { MapGoal } from "./contract";
import { type GlassMapModel, type GlassScene, goalReach, sceneAt } from "./glass/scene";
import type { Moving } from "./glass/stage";
import { type Lens } from "./lens";
import { pathOf, toGoal } from "./lines";
import { CARD_Z, FAR } from "./measures";
import { Pan } from "./pan";
import type { Spot, Spots } from "./place";
import type { NodeId } from "./plan";
import { Hover, matrixOf } from "./pose";
import {
  bottomOf,
  boundsOf,
  clearOf,
  type Far,
  farOf,
  isInSight,
  isWhole,
  type Point2,
  pointTo,
  type Room,
  roomAt,
  spotAt,
  zoomsOf,
} from "./sight";

/** What is to be seen, all of it in the pixels of the map as it is at zoom 1. */
export interface Picture {
  spots: Spots;
  room: Room;
  lens: Lens;
  model: GlassMapModel;
  goal: MapGoal | null;
  waiting: readonly number[];
  running: readonly number[];
  failed: readonly number[];
  /** Its cards are on their way. */
  moving: boolean;
  /** Without glass: the page draws the lines. */
  drawn: boolean;
}
export interface FarAway extends Far {
  asks: boolean;
}

const FADES = ["--fade-left", "--fade-top", "--fade-right", "--fade-bottom"];
/** From the edge of a card to its words, more or less. */
const INSET = 18;
/** What a title cannot use of its card while it stands there alone: above and below it, and the people. */
const TAKEN = { edge: 10, people: 58 };
/** How high a line of it is at its own size. */
const TITLE = 17;

/** Where somebody was on the map of a thread, while the app is open: which card they saw, where in the panel, how large. */
const places = new Map<number, { id: NodeId; x: number; y: number; zoom: number; taken: boolean }>();

const px = (n: number) => `${Math.round(n * 100) / 100}px`;
const whole = ({ x, y }: Point2): Point2 => ({ x: Math.round(x), y: Math.round(y) });

/** The smallest box around these cards. */
function boxOf(spots: readonly Spot[]): Spot {
  const left = Math.min(...spots.map((s) => s.x - s.w / 2));
  const right = Math.max(...spots.map((s) => s.x + s.w / 2));
  const y = Math.min(...spots.map((s) => s.y));
  return { x: (left + right) / 2, y, w: right - left, h: Math.max(...spots.map((s) => s.y + s.h)) - y, seen: 1 };
}

/** `moving`: the page waits for the picture. False: not yet, and the page has to stay as it is. */
export type Show = (scene: GlassScene, moving: Moving | null) => boolean;

export class MapView {
  readonly pan = new Pan();
  readonly hover = new Hover();
  /** Somebody has moved it: from then on they decide what is seen. */
  private taken = false;
  private under = false;
  private picture: Picture | null = null;
  /** Cards and room as large as they are seen now. */
  private now: { picture: Picture; zoom: number; spots: Spots; room: Room } | null = null;
  private cards = new Map<string, HTMLElement>();
  private paths: SVGPathElement[] = [];
  /** The card that stays where it is while others move. */
  private anchor: NodeId | null = null;
  private wasMoving = false;
  private next = 0;
  private last = 0;
  private owed: Moving | null = null;
  private far: FarAway | null = null;
  private listeners = new Set<() => void>();

  private section!: HTMLElement;
  private show: Show = () => true;

  constructor(private thread: number) {}

  attach(section: HTMLElement) {
    this.section = section;
  }

  /** `still`: it is where it shall be at once; `turns`: cards move under the pointer. */
  drawWith(show: Show, still: boolean, turns: boolean) {
    this.show = show;
    this.pan.still = still;
    this.hover.plain = !turns;
  }

  private get seen(): { spots: Spots; room: Room } | null {
    const { picture, now } = this;
    const { zoom } = this.pan;
    if (!picture) return null;
    if (now?.picture === picture && now.zoom === zoom) return now;
    const spots = new Map([...picture.spots].map(([id, spot]) => [id, spotAt(spot, zoom)] as const));
    this.now = { picture, zoom, spots, room: roomAt(picture.room, zoom) };
    return this.now;
  }

  // ---- What is to be seen

  set(picture: Picture) {
    const { picture: old, pan } = this;
    if (old) this.keep(old, picture);
    this.picture = picture;
    this.cards = new Map(
      [...this.section.querySelectorAll<HTMLElement>("[data-card]")].map((el) => [el.dataset.card!, el]),
    );
    this.paths = picture.drawn ? [...this.section.querySelectorAll<SVGPathElement>(".gm-lines path")] : [];
    pan.limit((zoom) => boundsOf(roomAt(picture.room, zoom)), zoomsOf(picture.room));
    if (!old) this.begin(picture);
    this.draw(picture.moving || this.wasMoving ? "all" : null);
    this.wasMoving = picture.moving;
    if (old && !picture.moving) this.stayWith(picture);
  }

  /** As long as nobody has moved the map, what matters most stays in sight: one calm way there, and not under the mouse. */
  private stayWith({ waiting, failed, running }: Picture) {
    const { seen } = this;
    if (!seen || this.taken || this.under || this.moves) return;
    const ids = [waiting, failed, running].find((some) => some.length) ?? [];
    const spots = ids.map((id) => seen.spots.get(id)).filter((s) => s !== undefined);
    if (!spots.length || spots.some((s) => isWhole(s, seen.room, this.pan.at))) return;
    this.pan.glide(pointTo(seen.room, spots[0]));
    this.wake("all");
  }

  /** The mouse is over the map, or has left it. */
  mouse(under: boolean) {
    this.under = under;
    if (under) return;
    this.point(null);
    if (this.picture && !this.picture.moving) this.stayWith(this.picture);
  }

  /** From now on the map stays where somebody put it. */
  take() {
    this.taken = true;
    if (this.hover.leave()) this.wake();
  }

  /** Nothing that changes moves the view of whoever is looking. */
  private keep(old: Picture, now: Picture) {
    if (this.anchor === null || !now.spots.has(this.anchor)) {
      const waits = this.taken ? undefined : now.waiting.find((id) => old.spots.has(id));
      this.anchor = waits ?? this.middle(now.spots);
    }
    const a = this.anchor === null ? undefined : old.spots.get(this.anchor);
    const b = this.anchor === null ? undefined : now.spots.get(this.anchor);
    const wider = (old.room.width - now.room.width) / 2;
    const { zoom } = this.pan;
    this.pan.shift({ x: (a && b ? b.x - a.x : 0) * zoom + wider, y: a && b ? (b.y - a.y) * zoom : 0 });
    if (!now.moving) this.anchor = null;
  }

  /** This card stays where it is at the next change. */
  hold(id: NodeId) {
    this.anchor = id;
  }

  /** The card in the middle of what is seen now. */
  private middle(among?: Spots): NodeId | null {
    const { seen } = this;
    if (!seen) return null;
    const { at } = this.pan;
    const [x, y] = [at.x + seen.room.width / 2, at.y + bottomOf(seen.room) / 2];
    let found: NodeId | null = null;
    let least = Infinity;
    for (const [id, s] of seen.spots) {
      const away = Math.hypot(s.x - x, s.y + s.h / 2 - y);
      if (away >= least || (among && !among.has(id)) || s.seen < 1) continue;
      least = away;
      found = id;
    }
    return found;
  }

  private begin(picture: Picture) {
    const before = places.get(this.thread);
    const spot = before && picture.spots.get(before.id);
    if (!spot || !before.taken) {
      this.pan.put(firstPlace(picture));
      return;
    }
    const { zoom } = before;
    this.taken = true;
    this.pan.put({ x: spot.x * zoom - before.x, y: spot.y * zoom - before.y }, zoom);
  }

  /** What somebody sees is found again when they come back. */
  remember() {
    const { at, zoom } = this.pan;
    const id = this.middle();
    const spot = id === null ? undefined : this.seen?.spots.get(id);
    if (id !== null && spot)
      places.set(this.thread, { id, x: spot.x - at.x, y: spot.y - at.y, zoom, taken: this.taken });
  }

  // ---- Somewhere else

  glideTo(id: NodeId) {
    const { seen } = this;
    const spot = seen?.spots.get(id);
    if (!seen || !spot) return;
    this.take();
    this.pan.glide(pointTo(seen.room, spot));
    this.wake("all");
  }

  /** For whoever goes from card to card by the keyboard. */
  comeTo(id: NodeId) {
    const { seen } = this;
    const spot = seen?.spots.get(id);
    if (seen && spot && !isWhole(spot, seen.room, this.pan.at)) this.glideTo(id);
  }

  /** So many times as large, towards this point of the panel or its middle. */
  zoomBy(times: number, towards?: Point2) {
    const { seen, pan } = this;
    if (!seen) return;
    this.take();
    pan.zoomBy(times, towards ?? { x: seen.room.width / 2, y: bottomOf(seen.room) / 2 });
    this.wake("all");
  }

  /** So far to the right, as long as there is more of the map. */
  aside(x: number) {
    const { at, moves } = this.pan;
    this.take();
    if (!moves) this.pan.put({ x: at.x + x, y: at.y });
    this.wake("all");
  }

  /** As it was seen first. */
  home() {
    if (!this.picture) return;
    this.take();
    this.taken = false;
    this.pan.fly(firstPlace(this.picture), 1);
    this.wake("all");
  }

  // ---- The clock

  get moves(): boolean {
    return this.pan.moves || this.pan.dragging;
  }

  /** The pointer is over this card, so far from its middle (Hover.point), or over none. */
  point(id: string | null, x = 0, y = 0) {
    const { hover } = this;
    if (id === null || this.moves || this.picture?.moving ? hover.leave() : hover.point(id, x, y)) this.wake();
  }

  /** `now`: it was moved at once, and that has to be seen too. */
  wake(now: Moving | null = null) {
    this.owed = now ?? this.owed;
    if (this.next) return;
    this.last = performance.now();
    this.next = requestAnimationFrame(this.step);
  }

  private step = (now: number) => {
    this.next = 0;
    const ms = Math.min(60, Math.max(0, now - this.last));
    const [moved, turned] = [this.pan.step(ms), this.hover.step(ms)];
    this.last = now;
    if (this.owed || moved || turned) this.draw(moved || this.owed === "all" ? "all" : "card");
    // (drawing may have asked for the next one already)
    if (this.owed || this.pan.moves || this.hover.moves) this.next ||= requestAnimationFrame(this.step);
  };

  stop() {
    cancelAnimationFrame(this.next);
    this.next = 0;
    this.remember();
  }

  // ---- The page

  private draw(moving: Moving | null) {
    const { picture, seen, pan } = this;
    if (!picture || !seen) return;
    const { zoom, zooming } = pan;
    const at = zooming ? pan.at : whole(pan.at);
    const scene = sceneAt(
      picture.model,
      seen.room,
      { at, zoom, sharp: !zooming, poseOf: this.hover.poseOf },
      picture.goal,
    );
    // (words never go ahead of their glass: if it is not ready, both wait)
    this.owed = this.show(scene, moving) ? null : moving;
    if (this.owed) {
      this.wake();
      return;
    }
    this.words(picture, scene);
    this.look(picture, seen, at);
  }

  private words({ spots, lens, model }: Picture, scene: GlassScene) {
    const { style } = this.section;
    const { at, zoom } = scene;
    const far = zoom < FAR.zoom;
    const grow = far ? Math.min(FAR.most, Math.max(1, FAR.title / zoom)) : 1;
    this.section.toggleAttribute("data-far", far);
    style.setProperty("--grow", grow.toFixed(3));
    style.setProperty("--bottom", px(scene.bottom));
    scene.edges.forEach((e, i) => style.setProperty(FADES[i], (1 - e).toFixed(3)));
    const inScene = new Map(scene.cards.map((card) => [card.id, card]));
    for (const [id, el] of this.cards) {
      const spot = inScene.get(id);
      const own = spot ?? spots.get(id as NodeId) ?? spots.get(Number(id));
      if (!own) continue;
      const large = spot?.zoom ?? zoom;
      if (spot) {
        put(el, spot, large, spot.near ? lens : null);
        const face = el.firstElementChild as HTMLElement;
        face.style.transform =
          spot.pose.lift || spot.pose.x || spot.pose.y ? matrixOf(spot, lens, large, spot.pose) : "";
        el.toggleAttribute("data-lit", spot.pose.lit > 0.5);
        const room = spot.h / large - TAKEN.edge - (spot.people.length ? TAKEN.people : 0);
        if (far) el.style.setProperty("--lines", String(Math.max(1, Math.floor(room / (TITLE * grow)))));
      } else {
        const s = spotAt(own, zoom);
        put(el, { ...s, x: Math.round(s.x - s.w / 2 - at.x) + s.w / 2, y: s.y - at.y }, zoom, null);
      }
    }
    this.paths.forEach((path, i) => {
      const line = model.lines[i];
      if (!line) return;
      path.style.transform = `translate(${px(-at.x)}, ${px(-at.y)}) scale(${zoom})`;
      if (line.goal) path.setAttribute("d", pathOf(toGoal(line, goalReach(scene, model))));
    });
  }

  // ---- What is out of sight

  private look({ waiting, running }: Picture, { spots, room }: { spots: Spots; room: Room }, at: Point2) {
    const asks = farOf(waiting, spots, room, at);
    const busy = !waiting.length && !running.some((id) => spots.has(id) && isInSight(spots.get(id)!, room, at));
    const found = asks ?? (busy ? farOf(running, spots, room, at) : null);
    const far = found && { ...found, along: Math.round(clearOf(found, spots, room, at)), asks: !!asks };
    const { far: old } = this;
    if (far === old) return;
    if (far && old && (Object.keys(far) as (keyof FarAway)[]).every((k) => far[k] === old[k])) return;
    this.far = far;
    this.listeners.forEach((tell) => tell());
  }

  subscribe = (tell: () => void) => {
    this.listeners.add(tell);
    return () => this.listeners.delete(tell);
  };
  farAway = () => this.far;
}

/** What waits for an answer, else what failed, else what is being done, else the end. */
function firstPlace({ spots, room, waiting, failed, running }: Picture): Point2 {
  const of = (ids: readonly number[]) => ids.map((id) => spots.get(id)).filter((s) => s !== undefined);
  const one = of(waiting)[0] ?? of(failed)[0];
  if (one) return pointTo(room, one);
  const busy = of(running);
  if (busy.length) {
    const all = boxOf(busy);
    const fits = all.h < bottomOf(room) * 0.8 && all.w < room.width;
    return pointTo(room, fits ? all : busy[0]);
  }
  const end = boundsOf(room);
  return { x: (end.x[0] + end.x[1]) / 2, y: end.y[1] };
}

/** Where a card is, how large it is seen, and how its edges lean when it is glass. Its words keep their own size in it:
 *  the browser draws them sharp at the size they are seen. */
function put({ style }: HTMLElement, spot: Spot, zoom: number, lens: Lens | null) {
  const scale = zoom === 1 ? "" : ` scale(${zoom})`;
  style.transform = `translate(${px(spot.x - spot.w / 2)}, ${px(spot.y)})${scale}`;
  style.width = px(spot.w / zoom);
  style.height = spot.h ? px(spot.h / zoom) : "";
  style.opacity = String(spot.seen);
  style.visibility = spot.seen > 0 && spot.h ? "" : "hidden";
  if (!lens) return;
  const lean = lens.lean(spot.y, spot.h, CARD_Z * zoom);
  const from = spot.x - lens.width / 2;
  style.setProperty("--lean", `${(-lean * from).toFixed(5)}rad`);
  style.setProperty("--lean-left", (lean * (from - spot.w / 2 + INSET * zoom)).toFixed(5));
  style.setProperty("--lean-right", (lean * (from + spot.w / 2 - INSET * zoom)).toFixed(5));
}
