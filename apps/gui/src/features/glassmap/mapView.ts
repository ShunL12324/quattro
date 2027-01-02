// The map under the panel: it takes what is to be seen, stands somewhere on it, and puts words and glass there in the
// same moment. Moving the view goes past React: only places change, and they change for every picture of the screen.
import type { MapGoal } from "./contract";
import { type GlassMapModel, type GlassScene, sceneAt } from "./glass/scene";
import { type Lens } from "./lens";
import { toGoal } from "./lines";
import { pathOf } from "./lines";
import { CARD_Z } from "./measures";
import { Pan } from "./pan";
import type { Spot, Spots } from "./place";
import type { NodeId } from "./plan";
import { bottomOf, boundsOf, type Far, farOf, isInSight, isWhole, type Point2, pointTo, type Room } from "./sight";

/** What is to be seen, all of it in the pixels of the map. */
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
}
export interface FarAway extends Far {
  asks: boolean;
}

/** From the edge of a card to its words, more or less. */
const INSET = 18;
/** The row with the files below the goal. */
export const FILES_ABOVE = 6;

/** Where somebody was on the map of a thread, while the app is open: which card they saw, and where in the panel. */
const places = new Map<number, { id: NodeId; x: number; y: number }>();

const px = (n: number) => `${Math.round(n)}px`;
const whole = ({ x, y }: Point2): Point2 => ({ x: Math.round(x), y: Math.round(y) });

/** The smallest box around these cards. */
function boxOf(spots: readonly Spot[]): Spot {
  const left = Math.min(...spots.map((s) => s.x - s.w / 2));
  const right = Math.max(...spots.map((s) => s.x + s.w / 2));
  const y = Math.min(...spots.map((s) => s.y));
  return { x: (left + right) / 2, y, w: right - left, h: Math.max(...spots.map((s) => s.y + s.h)) - y, seen: 1 };
}

export class MapView {
  readonly pan = new Pan();
  private picture: Picture | null = null;
  private cards = new Map<string, HTMLElement>();
  private paths: SVGPathElement[] = [];
  /** The card that stays where it is while others move. */
  private anchor: NodeId | null = null;
  private wasMoving = false;
  private next = 0;
  private last = 0;
  private owed = false;
  private far: FarAway | null = null;
  private listeners = new Set<() => void>();

  constructor(
    private section: HTMLElement,
    private thread: number,
    private show: (scene: GlassScene, moving: boolean) => boolean,
  ) {}

  /** The glass is another one. */
  drawWith(show: (scene: GlassScene, moving: boolean) => boolean) {
    this.show = show;
  }

  // ---- What is to be seen

  set(picture: Picture) {
    const { picture: old, pan } = this;
    this.picture = picture;
    this.cards = new Map(
      [...this.section.querySelectorAll<HTMLElement>("[data-card]")].map((el) => [el.dataset.card!, el]),
    );
    this.paths = [...this.section.querySelectorAll<SVGPathElement>(".gm-lines path")];
    if (old) this.keep(old, picture);
    pan.limit(boundsOf(picture.room));
    if (!old) pan.put(this.firstPlace(picture));
    this.draw(picture.moving || this.wasMoving);
    this.wasMoving = picture.moving;
  }

  /** Nothing that changes moves the view of whoever is looking. */
  private keep(old: Picture, now: Picture) {
    if (!this.anchor || !now.spots.has(this.anchor)) this.anchor = this.middle(old, now.spots);
    const a = this.anchor === null ? undefined : old.spots.get(this.anchor);
    const b = this.anchor === null ? undefined : now.spots.get(this.anchor);
    const wider = (old.room.width - now.room.width) / 2;
    this.pan.shift({ x: (a && b ? b.x - a.x : 0) + wider, y: a && b ? b.y - a.y : 0 });
    if (!now.moving) this.anchor = null;
  }

  /** This card stays where it is at the next change. */
  hold(id: NodeId) {
    this.anchor = id;
  }

  private middle({ spots, room }: Picture, among: Spots): NodeId | null {
    const { at } = this.pan;
    const [x, y] = [at.x + room.width / 2, at.y + bottomOf(room, at) / 2];
    let found: NodeId | null = null;
    let least = Infinity;
    for (const [id, s] of spots) {
      const away = Math.hypot(s.x - x, s.y + s.h / 2 - y);
      if (away >= least || !among.has(id) || s.seen < 1) continue;
      least = away;
      found = id;
    }
    return found;
  }

  private firstPlace({ spots, room, waiting, failed, running }: Picture): Point2 {
    const before = places.get(this.thread);
    const then = before && spots.get(before.id);
    if (then) return { x: then.x - before.x, y: then.y - before.y };
    const of = (ids: readonly number[]) => ids.map((id) => spots.get(id)).filter((s) => s !== undefined);
    const one = of(waiting)[0] ?? of(failed)[0];
    if (one) return pointTo(room, one);
    const busy = of(running);
    if (busy.length) {
      const all = boxOf(busy);
      const fits = all.h < bottomOf(room, { x: 0, y: 0 }) * 0.8 && all.w < room.width;
      return pointTo(room, fits ? all : busy[0]);
    }
    const end = boundsOf(room);
    return { x: (end.x[0] + end.x[1]) / 2, y: end.y[1] };
  }

  /** What somebody sees is found again when they come back. */
  remember() {
    const { picture, pan } = this;
    if (!picture) return;
    const id = this.middle(picture, picture.spots);
    const spot = id === null ? undefined : picture.spots.get(id);
    if (id !== null && spot) places.set(this.thread, { id, x: spot.x - pan.at.x, y: spot.y - pan.at.y });
  }

  glideTo(id: NodeId) {
    const spot = this.picture?.spots.get(id);
    if (!this.picture || !spot) return;
    this.pan.glide(pointTo(this.picture.room, spot));
    this.wake(true);
  }

  /** For whoever goes from card to card by the keyboard. */
  comeTo(id: NodeId) {
    const spot = this.picture?.spots.get(id);
    if (spot && !isWhole(spot, this.picture!.room, this.pan.at)) this.glideTo(id);
  }

  // ---- The clock

  get moves(): boolean {
    return this.pan.moves || this.pan.dragging;
  }

  /** `now`: it was moved at once, and that has to be seen too. */
  wake(now = false) {
    this.owed ||= now;
    if (this.next) return;
    this.last = performance.now();
    this.next = requestAnimationFrame(this.step);
  }

  private step = (now: number) => {
    this.next = 0;
    const { at } = this.pan;
    this.pan.step(Math.min(60, Math.max(0, now - this.last)));
    this.last = now;
    if (this.owed || at !== this.pan.at) this.draw(true);
    // (drawing may have asked for the next one already)
    if (this.owed || this.pan.moves) this.next ||= requestAnimationFrame(this.step);
  };

  stop() {
    cancelAnimationFrame(this.next);
    this.next = 0;
    this.remember();
  }

  // ---- The page

  private draw(moving: boolean) {
    const { picture } = this;
    if (!picture) return;
    const at = whole(this.pan.at);
    const scene = sceneAt(picture.model, picture.room, at, picture.goal);
    // (words never go ahead of their glass: if it is not ready, both wait)
    this.owed = !this.show(scene, moving);
    if (this.owed) {
      this.wake();
      return;
    }
    this.words(picture, scene, at);
    this.look(picture, at);
  }

  private words({ spots, lens, model, room }: Picture, scene: GlassScene, at: Point2) {
    const { style } = this.section;
    style.setProperty("--bottom", px(scene.bottom));
    scene.edges.forEach((e, i) => style.setProperty(`--edge-${i}`, (1 - e).toFixed(3)));
    const inScene = new Map(scene.cards.map((card) => [card.id, card]));
    for (const [id, el] of this.cards) {
      const spot = inScene.get(id);
      const own = spot ?? spots.get(id as NodeId) ?? spots.get(Number(id));
      if (!own) continue;
      const [x, y] = spot ? [spot.x, spot.y] : [own.x - at.x, own.y - at.y];
      put(el, { ...own, x, y }, spot?.near ? lens : null);
    }
    for (const el of this.section.querySelectorAll<HTMLElement>(".gm-files"))
      el.style.top = px(scene.bottom + (room.goal.h ? room.goal.h + FILES_ABOVE : 0));
    this.paths.forEach((path, i) => {
      const line = model.lines[i];
      if (!line) return;
      path.style.transform = `translate(${-at.x}px, ${-at.y}px)`;
      if (line.goal !== undefined) path.setAttribute("d", pathOf(toGoal(line, at.x + room.width / 2)));
    });
  }

  // ---- What is out of sight

  private look({ spots, room, waiting, running }: Picture, at: Point2) {
    const asks = farOf(waiting, spots, room, at);
    const busy = !waiting.length && !running.some((id) => spots.has(id) && isInSight(spots.get(id)!, room, at));
    const found = asks ?? (busy ? farOf(running, spots, room, at) : null);
    const far = found && { ...found, along: Math.round(found.along), asks: !!asks };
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

/** Where a card is, and how its edges lean when it is glass. */
function put({ style }: HTMLElement, spot: Spot, lens: Lens | null) {
  style.transform = `translate(${px(spot.x - spot.w / 2)}, ${px(spot.y)})`;
  style.width = px(spot.w);
  style.height = spot.h ? px(spot.h) : "";
  style.opacity = String(spot.seen);
  style.visibility = spot.seen > 0 && spot.h ? "" : "hidden";
  if (!lens) return;
  const lean = lens.lean(spot.y, spot.h, CARD_Z);
  const from = spot.x - lens.width / 2;
  style.setProperty("--lean", `${(-lean * from).toFixed(5)}rad`);
  style.setProperty("--lean-left", (lean * (from - spot.w / 2 + INSET)).toFixed(5));
  style.setProperty("--lean-right", (lean * (from + spot.w / 2 - INSET)).toFixed(5));
}
