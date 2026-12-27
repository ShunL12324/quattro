// The words in the space: from far the threads, closer by the steps, the goal and the people. They are buttons over the
// picture. A map leaves room for the words of its steps (plan.ts); all others go where they find some, and what found none
// or was cut is read in the card of what the pointer is on (hud.ts).
import { shownName } from "../../lib/format";
import { type Box, boxOf, clamp, overlap, smooth } from "./camera";
import { Hud, make, type Size, TINY } from "./hud";
import { DEEP, type Folk, GOAL_DEEP, PAIR, PLATE, tagged, type Words as Lot } from "./layout";
import type { Link, Zone } from "./model";
import {
  type Bit,
  type Card,
  cardForJob,
  cardForPerson,
  cardForThread,
  corners,
  headBox,
  type Label,
  named,
  nameOf,
  NOW,
  saidOf,
  type Say,
  show,
  spokenOf,
  stoneBox,
  titleOf,
  toldOf,
  type Words,
} from "./names-helpers";
import { drawZones, type NamesZoneContext, toldZone, type ZonePainterHost } from "./names-zones";
import { ASIDE, BESIDE, FLOOR, GOAL, type Need, type Route, type Step } from "./plan";
import { rowsOf, short, widthOf } from "./text";
import { apart, type Block, type Now, type Person, type Thing, type Things, type Thread } from "./things";

export { headBox, named, type Say } from "./names-helpers";

/** Words of a step: their size, and how deep a line of them is (space.css has the same). */
const [SMALL, LINE] = [12, 16];
/** Lines of a step at most: for its name, and for what is said of it. */
const [NAME, SAID] = [3, 4];
/** What somebody does changes all the time: it has always the same room, so that nothing moves for it. */
const DOES = { w: 132, n: 2 };
const MOST = 4000;
const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l5 5-5 5"/></svg>';

export interface NamesDrawArgs {
  n: Now;
  things: Things;
  links: Link[];
  say: Say;
  size: Size;
  titled: Thread | null;
  back: boolean;
  lot: Lot;
}

interface StepContext {
  n: Now;
  say: Say;
  size: Size;
  taken: Box[];
  stones: { o: Block; box: Box }[];
  heads: { o: Person; box: Box }[];
  paths: Map<Thread, number[][]>;
}

interface EdgeMarkContext {
  n: Now;
  say: Say;
  size: Size;
  top: number;
  placed: Box[];
}

export class Names {
  private labels = new Map<string, Label>();
  /** What other threads ask, while one is looked at. */
  private others: HTMLButtonElement;
  /** The thread that mark names; null when it speaks of several. */
  private calling: Thread | null = null;
  /** The threads whose own words say that they wait for the boss. */
  private asking = new Set<Thread>();
  private marks: HTMLButtonElement[] = [];
  private thingOf = new WeakMap<Element, Thing>();
  private box: HTMLElement;
  private hud: Hud;
  /** What lies above the heading and its soft edge: the ways to other threads. */
  private over: HTMLElement;
  private font = "";
  private wide = new WeakMap<HTMLElement, { text: string; w: number }>();
  /** Where the words of the last picture stand. */
  words: Box[] = [];
  /** The app's text size: 1 is its usual one. */
  k = 1;
  /** What was fitted: the same words are asked for in every picture. */
  private fitted = new Map<string, string>();
  private laid = new Map<string, Words>();
  /** What the pointer is on has words that are not all there. */
  private missing = false;
  /** The steps whose words are not all there. */
  private cut = new Set<number>();
  /** Who is at no step and whose words are not all there. */
  private untold = new Set<string>();
  /** Where the words of the people on the floor of a thread end. */
  private under = new Map<Thread, number>();
  private used = new Set<string>();
  private zoneHost: ZonePainterHost;

  constructor(host: HTMLElement) {
    this.box = make("div", "space-names", host);
    this.hud = new Hud(host);
    this.over = make("div", "space-names space-over", host);
    this.others = this.mark();
    this.zoneHost = {
      getK: () => this.k,
      getWords: () => this.words,
      under: this.under,
      asking: this.asking,
      markMissing: () => {
        this.missing = true;
      },
      width: (text, size, weight) => this.width(text, size, weight),
      fit: (text, width, lines, size, weight, least) => this.fit(text, width, lines, size, weight, least),
      label: (key, thing) => this.label(key, thing),
      write: (l, name, bits, spoken) => this.write(l, name, bits, spoken),
      put: (key, l, box, alpha) => this.put(key, l, box, alpha),
    };
  }
  /** What a word stands for. */
  of(el: Element | null): Thing | null {
    const button = el?.closest("button");
    return (button && this.thingOf.get(button)) ?? null;
  }
  /** The app's letters, as they are now. */
  measure() {
    const style = getComputedStyle(this.hud.title);
    const font = style.fontFamily || "sans-serif";
    const k = (parseFloat(style.fontSize) || 13) / 13;
    if (font === this.font && k === this.k) return;
    this.font = font;
    this.k = k;
    this.fitted.clear();
    this.laid.clear();
    this.hud.measure(this.font, this.k);
    this.wide = new WeakMap();
  }
  /** How wide a mark is with this text. Read once: a look at the page in every picture lays all of it out again. */
  private widthAs(m: HTMLElement, text: string) {
    const was = this.wide.get(m);
    if (was?.text === text && was.w) return was.w;
    m.lastElementChild!.textContent = text;
    const w = m.offsetWidth;
    this.wide.set(m, { text, w });
    return w;
  }
  /** The way back to all threads. */
  home(el: Element) {
    return this.hud.back.contains(el) || (!this.calling && this.others.contains(el));
  }
  /** The thread the mark leads to, when it names one. */
  leads(el: Element): Thread | null {
    return this.others.contains(el) ? this.calling : null;
  }
  /** What the words at the edges leave of a panel for the map of a thread. */
  room(...of: Parameters<Hud["room"]>) {
    return this.hud.room(...of);
  }
  /** The room for the words by a step: its name, who is at it and what they do, or what it needs. */
  needs(thread: number, { steps }: Route, say: Say): Need {
    return (id, wide) => {
      const s = steps.get(id);
      if (!s || !NOW.includes(s.is)) return;
      const { w, h } = this.wordsOf(s, thread, say, wide);
      // (the piece that has come off a broken one lies beside it)
      if (s.is !== "run") return { w: w + (s.is === "bad" ? 14 : 0), h };
      const name = this.lay([nameOf(s, say)], wide, NAME);
      return { w: Math.max(name.w, Math.min(wide, DOES.w * this.k)), h: name.h + DOES.n * LINE * this.k };
    };
  }
  /** What stands by a step where there is all the room for it. */
  private wordsOf(s: Step, thread: number, say: Say, wide: number) {
    return this.lay([nameOf(s, say), ...saidOf(s, thread, say)], wide, NAME, s.is === "run" ? DOES.n : SAID);
  }
  /** Bits under one another, each in a few lines at most. */
  private lay(bits: Bit[], wide: number, name: number, said = SAID): Words {
    const key = `${wide.toFixed(1)}/${name}/${said}/${bits.map((b) => b.join("|")).join("/")}`;
    let out = this.laid.get(key);
    if (out) return out;
    out = { bits: [], w: 0, h: 0, whole: true };
    for (const [tag, text, kind, tail] of bits) {
      const weight = tag === "b" || kind === "ask" ? 600 : 400;
      const most = tag === "b" ? name : said;
      const rows = (t: string) => rowsOf(t, wide, (t) => this.width(t, SMALL, weight));
      const whole = (t: string) => (tail ? `${t} ${tail}` : t);
      let cut = this.fit(text, wide, most, SMALL, weight);
      if (tail && rows(whole(cut)).n > most)
        cut = this.fit(text, wide - this.width(` ${tail}`, SMALL, weight), most, SMALL, weight);
      const { n, w } = rows(whole(cut));
      out.bits.push([tag, cut, kind, tail]);
      out.w = Math.max(out.w, Math.ceil(w) + 1);
      out.h += n * LINE * this.k;
      if (cut !== text) out.whole = false;
    }
    if (this.laid.size > MOST) this.laid.clear();
    this.laid.set(key, out);
    return out;
  }
  private width(text: string, size: number, weight = 400) {
    return widthOf(text, `${weight} ${size * this.k}px ${this.font}`);
  }
  private fit(text: string, width: number, lines: number, size: number, weight = 400, least?: number) {
    const key = `${width.toFixed(1)}/${lines}/${size}/${weight}/${least}/${text}`;
    let out = this.fitted.get(key);
    if (out === undefined) {
      out = short(text, width, lines, (t) => this.width(t, size, weight), least);
      if (this.fitted.size > MOST) this.fitted.clear();
      this.fitted.set(key, out);
    }
    return out;
  }
  /** `thing`: what a click on it means; without one it is only read. */
  private label(key: string, thing?: Thing): Label {
    let l = this.labels.get(key);
    if (!l) {
      l = { el: make(thing ? "button" : "div", "", this.box), alpha: 0, says: "" };
      l.el.style.visibility = "hidden";
      this.labels.set(key, l);
    }
    if (thing) this.thingOf.set(l.el, thing);
    return l;
  }
  /** `spoken`: what a screen reader says instead of the bits. */
  private write(l: Label, name: string, bits: Bit[], spoken = "") {
    const says = JSON.stringify([name, bits, spoken]);
    if (l.says === says) return;
    l.says = says;
    l.el.className = name;
    l.el.replaceChildren(
      ...bits
        .filter(([, text]) => text)
        .map(([tag, text, kind, tail]) => {
          const el = document.createElement(tag);
          el.textContent = text;
          if (kind) el.dataset.is = kind;
          if (tail) el.append(" ", Object.assign(document.createElement("i"), { textContent: tail }));
          return el;
        }),
    );
    if (spoken) l.el.setAttribute("aria-label", spoken);
    else l.el.removeAttribute("aria-label");
  }
  /** What is said under the goal of a thread: what holds it up, or what ties it to another thread. */
  why(id: number, { steps, holds }: Route, ...rest: [(id: number) => string | undefined, Link[], Say]) {
    const [say, held] = [rest[2], steps.get(holds[0])];
    if (!held) return this.because(id, ...rest);
    return (held.is === "bad" ? say.stuck : say.goal)(titleOf(held, say));
  }
  /** Why a thread stands where it does: its strongest tie. `name`: of a thread that is there. */
  because(id: number, name: (id: number) => string | undefined, links: Link[], say: Say) {
    const mine = links.flatMap((l) => {
      const other = l.a === id ? l.b : l.b === id ? l.a : undefined;
      const said = other !== undefined && name(other);
      return said ? [{ ...l, name: said }] : [];
    });
    const waits = mine.find((l) => l.waits === id);
    if (waits) return say.waits(waits.name);
    const holds = mine.find((l) => l.waits !== undefined);
    if (holds) return say.holds(holds.name);
    const most = mine.filter((l) => l.files).sort((a, b) => b.files - a.files)[0];
    return most ? say.shares(most.files, most.name) : "";
  }

  /** `lot`: where the words of the threads go while all of them are in view. */
  draw({ n, things, links, say, size, titled, back, lot }: NamesDrawArgs) {
    const { w: W, h: H } = size;
    const name = (id: number) => (things.threads.get(id)?.live ? things.threads.get(id)!.zone.name : undefined);
    const why = (h: Thread) => this.because(h.id, name, links, say);
    const route = titled?.plot.route;
    this.hud.draw(titled, back, titled ? this.why(titled.id, titled.plot.route, name, links, say) : "", say, size);
    this.hud.stuck(route?.steps.get(route.holds[0])?.is === "bad");
    const top = this.hud.top;
    this.used = new Set();
    this.under.clear();
    this.words = [];
    this.missing = false;

    const threads = [...things.threads.values()].filter((h) => h.live);
    const rank = (o: Block) => (NOW.indexOf(o.job.is) + 9) % 9;
    const steps = threads
      .flatMap((h) => {
        const near = smooth(0.7, 1, h.open) * h.dim;
        return near < 0.03 ? [] : [...h.plot.steps.values()].map((o) => ({ o, alpha: near * o.a }));
      })
      .sort((a, b) => rank(a.o) - rank(b.o));
    const people = [...things.people.values()].filter(
      (o) => o.live && o.at && !o.trip && o.h.dim > 0.3 && o.shown !== 0,
    );
    const heads = people.map((o) => ({ o, box: headBox(o, n) }));
    const words: Box[] = [[0, 0, W, top]];
    // (no word lies on a stone, also not on one that gets its own words later)
    const stones = steps.filter(({ alpha }) => alpha > 0.03).map(({ o }) => ({ o, box: stoneBox(o, n) }));
    const paths = new Map(
      [...new Set(steps.map(({ o }) => o.h))].map((h) => [
        h,
        h.plot.strong().map(([x, z]) => n.eye.at(h.x + h.k * x, 0, h.z + h.k * z)),
      ]),
    );
    const stepCtx: StepContext = { n, say, size, taken: words, stones, heads, paths };
    for (const { o, alpha } of steps) this.step(o, alpha, stepCtx);
    for (const o of things.people.values())
      if (o.live && o.at && o.h.dim > 0.3) this.person(o, n, say, W, this.alone(o, things) ? FLOOR : things.apart(o.h));
    this.tags(things, n);
    this.asking.clear();
    this.names(threads, { n, say, titled, frame: { w: W, h: H, top }, heads, lot });
    // (after the names: what a thread asks in its own words needs no mark)
    this.edges(n, things, say, size, top);

    this.hud.point(this.card(n, why, say), W, H);

    for (const [key, l] of this.labels) {
      if (this.used.has(key)) continue;
      show(l, 0);
      if (l.alpha > 0.01) continue;
      l.el.remove();
      this.labels.delete(key);
    }
  }
  /** The names of those at one step, in one line on the side of it that is free. */
  private tags(things: Things, n: Now) {
    const at = new Map<string, Person[]>();
    for (const o of things.people.values()) {
      if (!o.live || !o.at || !o.h.called || o.h.dim <= 0.3) continue;
      const key = `n${o.h.id}/${o.step ?? o.name}`;
      at.set(key, [...(at.get(key) ?? []), o]);
    }
    for (const [key, all] of at) {
      const { h, step, name } = all[0];
      const node = step === null ? undefined : h.plot.plan.nodes.get(step);
      const o = (step === null ? undefined : h.plot.steps.get(step)) ?? (step === GOAL ? h.plot.end : undefined);
      const body = boxOf(all.flatMap((p) => corners(headBox(p, n))));
      let plate: Box = [body[0], body[3], body[2], body[3]];
      if (o && node) {
        const [w, d] = [PLATE * node.k, (step === GOAL ? GOAL_DEEP : DEEP) * node.k];
        const to = (x: number, z: number) => n.eye.at(h.x + h.k * x, 0, h.z + h.k * z);
        plate = [...to(o.x - w, o.z - d), ...to(o.x + w, o.z + d)];
      }
      const text = all.map((p) => shownName(p.name)).join(", ");
      const w = this.width(text, SMALL) + 4;
      const l = this.label(key, all.length === 1 ? all[0] : h);
      this.write(l, "space-tag is-named", [["span", text]]);
      const side = h.to.tags?.get(`${step ?? name}`) ?? "under";
      const box = tagged(side, plate, body, w, this.k);
      const seen = h.called! * h.dim * (all.some((p) => p.trip) ? 0 : 1);
      if (seen > 0.03) this.under.set(h, Math.max(this.under.get(h) ?? 0, box[3]));
      this.put(key, l, box, seen);
    }
  }
  /** Who is on the map of a thread, and where. */
  folk({ people }: Zone, { steps, goal }: Route, nodes: Map<number, { x: number; z: number; k: number }>): Folk[] {
    const all = people.map(({ one, at }) => ({
      name: this.width(shownName(one.name), SMALL) + 4,
      one,
      step: at !== null && steps.has(at) ? at : goal ? GOAL : null,
    }));
    return all.map(({ name, one, step }, i) => {
      const beside = all.filter((q) => q.step === step);
      const off = beside.indexOf(all[i]) - (beside.length - 1) / 2;
      const node = step === null ? undefined : nodes.get(step);
      return node
        ? { at: `${step}`, step, name, x: node.x + off * PAIR * node.k, z: node.z, k: node.k }
        : { at: one.name, step: null, name, x: off * apart(beside.length), z: 8, k: 1 };
    });
  }
  private alone({ h, key }: Person, things: Things) {
    return ![...things.people.values()].some((p) => p.live && p.h === h && p.step === null && p.key !== key);
  }
  /** All there is to read of what the pointer is on, unless it stands there already. */
  private card({ hovered: o, eye }: Now, because: (h: Thread) => string, say: Say): Card | undefined {
    if (!o) return;
    if (o.kind === "person") return cardForPerson(o, eye, say, this.cut, this.untold);
    if (o.kind === "job") {
      const told = toldOf(o.job);
      if (!this.missing && !told.length) return;
      return cardForJob(o, eye, this.missing, say, told);
    }
    if (!this.missing) return;
    return cardForThread(o, eye, because, say);
  }
  private put(key: string, l: Label, [x0, y0, x1, y1]: Box, alpha: number) {
    this.used.add(key);
    l.el.style.transform = `translate(${x0.toFixed(1)}px,${y0.toFixed(1)}px)`;
    l.el.style.width = `${(x1 - x0).toFixed(1)}px`;
    l.el.style.height = `${(y1 - y0).toFixed(1)}px`;
    show(l, alpha);
  }

  private fitNowStep(
    o: Block,
    say: Say,
    spots: ((w: Words) => Box)[],
    fits: (b: Box) => boolean,
  ): [Words | undefined, Box] {
    const { h, job: s } = o;
    const wide = o.n.wide || DOES.w * this.k;
    const all: Bit[] = [nameOf(s, say), ...saidOf(s, h.id, say)];
    const ways = [
      () => this.wordsOf(s, h.id, say, wide),
      () => this.lay(all, wide, 2, 1),
      () => this.lay(all, wide, 1, 1),
      () => this.lay(all.slice(0, s.is === "run" ? 1 : 2), wide, 1, 1),
      () => this.lay(all.slice(0, 1), DOES.w * this.k, 2),
    ];
    for (const way of ways) {
      const it = way();
      for (const put of spots) {
        const b = put(it);
        if (fits(b)) return [it, b];
      }
    }
    return [undefined, [0, 0, 0, 0]];
  }

  private fitIdleStep(
    o: Block,
    l: Label,
    say: Say,
    right: (w: Words) => Box,
    leftAt: { x0: number; my: number; fits: (b: Box) => boolean },
  ): [Words | undefined, Box] {
    const text: Bit[] = [["b", titleOf(o.job, say)]];
    const left = (t: Words): Box => [leftAt.x0 - 6 - t.w, leftAt.my - t.h / 2, leftAt.x0 - 6, leftAt.my + t.h / 2];
    const places: [string, number, number, (w: Words) => Box][] = [
      ["r1", 190, 1, right],
      ["r2", 120, 2, right],
      ["r3", 90, 3, right],
      ["r4", 190, 3, right],
      ["l1", 190, 1, left],
      ["l2", 110, 2, left],
      ["l3", 84, 3, left],
      ["l4", 190, 3, left],
    ];
    // (as long as it can it stays where it is)
    const kept = places.find(([key]) => key === l.spot);
    l.spot = undefined;
    for (const [key, wide, rows, put] of kept ? [kept, ...places] : places) {
      const it = this.lay(text, wide * this.k, rows);
      const b = put(it);
      if (!it.whole || !leftAt.fits(b)) continue;
      l.spot = key;
      return [it, b];
    }
    return [undefined, [0, 0, 0, 0]];
  }

  /**
   * A step and its words, which are one button. What the boss has to know of has them at its right, where the map keeps room
   * for them, in fewer words where that is not enough; any other has its name where there is room for all of it.
   */
  private step(o: Block, alpha: number, { n, say, size: { w: W, h: H }, taken, stones, heads, paths }: StepContext) {
    const { h, job: s } = o;
    let [x0, y0, x1, y1] = stoneBox(o, n);
    const l = this.label(`s${s.id}`, o);
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const now = NOW.includes(s.is);
    let [words, at]: [Words | undefined, Box] = [undefined, [0, 0, 0, 0]];
    if (alpha > 0.03) {
      const stepPaths = paths.get(h)!;
      const others = heads.filter((p) => p.o.h !== h || p.o.step !== s.id);
      const free = (b: Box) =>
        !taken.some((q) => overlap(q, b) > 0) &&
        !stones.some((q) => q.o !== o && overlap(q.box, b) > 0) &&
        !others.some((p) => overlap(p.box, b) > 16) &&
        !stepPaths.some(([px, py]) => px > b[0] - 2 && px < b[2] + 2 && py > b[1] + 3 && py < b[3] - 4);
      // (whoever stands at it may hold something that reaches over its plate)
      const own = heads.filter((p) => p.o.h === h && p.o.step === s.id).map((p) => p.box[2] + 4);
      const right = ({ w, h }: Words): Box => {
        const x = Math.max(x1 + BESIDE - 2, ...own);
        // (more lines than the plate is deep go up from its near edge)
        const y = h < y1 - y0 ? my - h / 2 : y1 - h;
        return [x, y, x + w, y + h];
      };
      const from = s.waits.length ? mx + ASIDE * this.k : x0;
      const under = ({ w, h }: Words): Box => [from, y1 + 2, from + w, y1 + 2 + h];
      [words, at] = now
        ? this.fitNowStep(o, say, o.n.under ? [under, right] : [right, under], (b) => b[2] <= W - 2 && free(b))
        : this.fitIdleStep(o, l, say, right, { x0, my, fits: (b) => b[0] >= 4 && b[2] <= W - 4 && free(b) });
      if (words) taken.push([at[0] - 2, at[1], at[2] + 2, at[3]]);
      if (words?.whole && words.bits.length > (now ? saidOf(s, h.id, say).length : 0)) this.cut.delete(s.id);
      else this.cut.add(s.id);
      const hoveredHere =
        n.hovered === o || (n.hovered?.kind === "person" && n.hovered.step === s.id && n.hovered.h === h);
      if (hoveredHere) this.missing = this.cut.has(s.id);
    }
    let pad = "";
    if (words) {
      const [bx, by] = [Math.min(x0, at[0]), Math.min(y0, at[1])];
      const end = Math.max(x1, at[2] + 1);
      pad = `${(at[1] - by).toFixed(1)}px ${(end - at[2] - 1).toFixed(1)}px 0 ${(at[0] - bx).toFixed(1)}px`;
      [x0, y0, x1, y1] = [bx, by, end, Math.max(y1, at[3])];
    } else {
      // (a small one is hard to hit: its button is larger)
      const r = Math.max(12, (x1 - x0) / 2);
      [x0, y0, x1, y1] = [mx - r, Math.min(y0, my - 12), mx + r, Math.max(y1, my + 12)];
    }
    this.write(l, `space-step is-${s.is}`, words?.bits ?? [], spokenOf(s, say));
    l.el.style.padding = pad;
    this.put(`s${s.id}`, l, [x0, y0, x1, y1], y1 < 0 || y0 > H ? 0 : alpha);
  }
  /** Somebody: their figure opens their window. Who is at no step has their name under it. */
  private person(o: Person, n: Now, say: Say, W: number, apart: number) {
    const far = o.h.to.row && named(o) ? smooth(0.7, 1, o.h.flat!) : 0;
    const near = Math.max(smooth(0.7, 1, o.h.open), far, o.h.called ?? 0) * o.h.dim * (o.trip ? 0 : 1);
    const box = headBox(o, n);
    const name = shownName(o.name);
    const does = say.doing[o.key]?.words ?? "";
    const key = `p${o.key}`;
    const face = this.label(key, o);
    this.write(face, "space-face", [], does ? `${name}: ${does}` : name);
    this.put(key, face, box, near);
    if (far) {
      const [x, y] = [(box[0] + box[2]) / 2, box[3]];
      const w = n.eye.at(o.at![0] + o.h.to.row!.gap, 0, o.at![2])[0] - x - 2;
      const l = this.label(`${key}+`, o);
      this.write(l, "space-tag", [["span", this.fit(name, w, 1, 12)]]);
      return this.put(`${key}+`, l, [x - w / 2, y, x + w / 2, y + 16 * this.k], near);
    }
    if (o.step !== null || o.h.called) return;
    const { crew } = o.h.plot.plan;
    if (crew?.words === 0) return void this.untold.add(o.key);
    const l = this.label(`${key}+`, o);
    // (no wider than the way to the one beside them)
    const [a, b] = [0, apart * o.h.k].map((d) => n.eye.at(o.h.x + d, 0, o.h.z)[0]);
    const w = Math.min(180 * this.k, b - a - 10);
    const x = clamp((box[0] + box[2]) / 2 - w / 2, 4, W - w - 4);
    const [called, doing] = [this.fit(name, w, 1, 13, 600), crew?.words === 1 ? "" : this.fit(does, w, 2, 12)];
    if (called === name && doing === does) this.untold.delete(o.key);
    else this.untold.add(o.key);
    // (one or two letters of a name say nothing: it is in the card then)
    if (called !== name && [...called.replace("…", "")].length < 3) return;
    this.write(l, "space-tag", [
      ["b", called],
      ["span", doing, o.one.does === "stuck" ? "bad" : undefined],
    ]);
    const end = box[3] + 2 + (doing ? 54 : 18) * this.k;
    if (near > 0.03) this.under.set(o.h, end);
    this.put(`${key}+`, l, [x, box[3] + 2, x + w, end], near);
  }

  /** The words of a thread beside its people and its map; `who` is there and has no name of their own. */
  told(zone: Zone, route: Route, width: number, most: number, who: string, say: Say): { bits: Bit[]; lines: number } {
    return toldZone(this.zoneHost, zone, route, { width, most }, who, say);
  }
  /** From above: the name of each thread, how far it is and who is there, and what holds it up. */
  private names(threads: Thread[], ctx: NamesZoneContext) {
    drawZones(this.zoneHost, threads, ctx);
  }

  private drawOthersMark(n: Now, things: Things, say: Say, { w: W, h: H }: Size) {
    // over the map of a thread one mark is enough: which thread, or how many
    const far = n.focus ? [...things.steps()].filter((o) => o.job.is === "ask" && o.h !== n.focus) : [];
    const rooms = [...new Set(far.map((o) => o.h))];
    this.others.style.visibility = rooms.length ? "" : "hidden";
    if (!rooms.length) return;
    const one = rooms.length === 1 ? rooms[0] : null;
    const text = one ? say.calls(one.zone.name) : say.others(rooms.length);
    // (it leads to the thread it names; of several, to where all of them are seen)
    this.calling = one;
    const w = this.widthAs(this.others, this.fit(text, W - 170 * this.k, 1, 12, 600));
    this.others.style.transform = `translate(${(W - w - 10).toFixed(1)}px,${H < TINY ? H - 32 * this.k : 6}px)`;
  }

  private placeEdgeMark(o: Block, i: number, { n, say, size: { w: W, h: H }, top, placed }: EdgeMarkContext): boolean {
    const at = [o.h.x + o.h.k * o.x, 14 * o.h.k, o.h.z + o.h.k * o.z] as const;
    const [x, y] = n.eye.at(...at);
    const behind = n.eye.behind(...at);
    if (!behind && x > 8 && x < W - 8 && y > top && y < H - 8) return false;
    const m = (this.marks[i] ??= this.mark());
    const [dx, dy] = behind ? [W / 2 - x, Math.abs(y - H / 2) + H] : [x - W / 2, y - H / 2];
    const w = this.widthAs(m, say.asks);
    const f = Math.min(
      1,
      (W / 2 - 10 - w / 2) / Math.abs(dx || 1),
      (H / 2 - (dy < 0 ? top + 17 : 23)) / Math.abs(dy || 1),
    );
    const mx = clamp(W / 2 + dx * f - w / 2, 10, W - w - 10);
    const my = clamp(H / 2 + dy * f - 13, top + 4, H - 36);
    const box: Box = [mx, my, mx + w, my + 26];
    // (two on the same side are one way to go)
    if (placed.some((q) => overlap(q, box) > 0)) return false;
    placed.push(box);
    this.thingOf.set(m, o);
    (m.firstElementChild as SVGElement).style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
    m.style.transform = `translate(${mx.toFixed(1)}px,${my.toFixed(1)}px)`;
    m.style.visibility = "";
    return true;
  }

  /** What waits for the boss is never out of sight: when it lies outside, a mark at the edge shows the side. */
  private edges(n: Now, things: Things, say: Say, size: Size, head: number) {
    this.drawOthersMark(n, things, say, size);
    const top = head || 8;
    const placed: Box[] = [];
    // (on the way back to all of them each comes into sight by itself)
    const { view, goal, all } = n;
    const back = !!all && goal.s === all.s && goal.x === all.x && goal.z === all.z;
    const going = back && (Math.abs(view.s - goal.s) > 0.01 || Math.hypot(view.x - goal.x, view.z - goal.z) > 4);
    const ctx: EdgeMarkContext = { n, say, size, top, placed };
    let i = 0;
    for (const o of things.steps()) {
      if (n.focus || going || o.job.is !== "ask" || this.asking.has(o.h)) continue;
      if (this.placeEdgeMark(o, i, ctx)) i++;
    }
    for (; i < this.marks.length; i++) this.marks[i].style.visibility = "hidden";
  }
  private mark() {
    const m = make("button", "space-mark", this.over);
    m.innerHTML = ARROW;
    m.append(document.createElement("span"));
    return m;
  }
}
