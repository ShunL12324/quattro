// The words in the space: from far the threads, closer by the steps, the goal and the people. They are buttons over the
// picture. A map leaves room for the words of its steps (plan.ts); all others go where they find some, and what found none
// or was cut is read in the card of what the pointer is on (hud.ts).
import { shownName } from "../../lib/format";
import type { Standing } from "../../lib/threads";
import { type Box, boxOf, clamp, overlap, rim, smooth } from "./camera";
import { type Card, Hud, TINY } from "./hud";
import { DEEP, type Folk, GOAL_DEEP, LINE as ROW, PAIR, PLATE, tagged, type Words as Lot } from "./layout";
import { type Held, type Link, type Now as Doing, personKey, type Zone } from "./model";
import { ease } from "./motion";
import { ASIDE, BESIDE, FLOOR, GOAL, type Is, type Need, PAST, pointsOf, type Route, type Step } from "./plan";
import { rowsOf, short, widthOf } from "./text";
import { apart, type Block, type Now, type Person, type Thing, type Things, type Thread } from "./things";

/** What the words say, in the boss's language. */
export interface Say {
  /** What everybody does now, by `personKey`. */
  doing: Record<string, Doing>;
  back: string;
  asks: string;
  blocked: string;
  handed: string;
  nobody: string;
  state(standing: Standing): string;
  /** So many of so many steps are finished. */
  count(done: number, total: number): string;
  /** The same for a thread seen from far. */
  far(done: number, total: number): string;
  /** The same with the word for them. */
  steps(done: number, total: number): string;
  /** So many more people are there. */
  more(n: number): string;
  past(n: number): string;
  /** So many other threads wait for the boss. */
  others(n: number): string;
  /** This thread waits for the boss. */
  calls(thread: string): string;
  /** What holds a thread up. */
  held(is: Held["is"]): string;
  waits(thread: string): string;
  holds(thread: string): string;
  shares(files: number, thread: string): string;
  /** What holds up the goal of a thread. */
  goal(step: string): string;
  /** The same where that step is blocked. */
  stuck(step: string): string;
}
interface Label {
  el: HTMLElement;
  alpha: number;
  says: string;
  /** Which of the places for a name it has. */
  spot?: string;
}
/** `tail`: what stands after the text and is never cut. */
type Bit = [tag: string, text: string, kind?: string, tail?: string];
/** Words in their lines: what they say, and the room they take. */
interface Words {
  bits: Bit[];
  w: number;
  h: number;
  /** All of it is there, no word is missing. */
  whole: boolean;
}

/** Words of a step: their size, and how deep a line of them is (space.css has the same). */
const [SMALL, LINE] = [12, 16];
/** Lines of a step at most: for its name, and for what is said of it. */
const [NAME, SAID] = [3, 4];
/** What somebody does changes all the time: it has always the same room, so that nothing moves for it. */
const DOES = { w: 132, n: 2 };
/** Points of a task in the card at most. */
const POINTS = 7;
const MOST = 4000;
const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l5 5-5 5"/></svg>';

export const make = <K extends keyof HTMLElementTagNameMap>(tag: K, name: string, parent: HTMLElement) => {
  const el = document.createElement(tag);
  el.className = name;
  if (el instanceof HTMLButtonElement) el.type = "button";
  parent.append(el);
  return el;
};

interface Size {
  w: number;
  h: number;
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

  constructor(host: HTMLElement) {
    this.box = make("div", "space-names", host);
    this.hud = new Hud(host);
    this.over = make("div", "space-names space-over", host);
    this.others = this.mark();
  }
  /** What a word stands for. */
  of(el: Element | null): Thing | null {
    const button = el?.closest("button");
    return (button && this.thingOf.get(button)) ?? null;
  }
  /** What was fitted: the same words are asked for in every picture. */
  private fitted = new Map<string, string>();
  private laid = new Map<string, Words>();
  /** The app's letters, as they are now. */
  measure() {
    this.fitted.clear();
    this.laid.clear();
    const style = getComputedStyle(this.hud.title);
    this.font = style.fontFamily || "sans-serif";
    this.k = (parseFloat(style.fontSize) || 13) / 13;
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
  draw(
    n: Now,
    things: Things,
    links: Link[],
    say: Say,
    { w: W, h: H }: Size,
    titled: Thread | null,
    back: boolean,
    lot: Lot,
  ) {
    const name = (id: number) => (things.threads.get(id)?.live ? things.threads.get(id)!.zone.name : undefined);
    const why = (h: Thread) => this.because(h.id, name, links, say);
    const route = titled?.plot.route;
    this.hud.draw(titled, back, titled ? this.why(titled.id, titled.plot.route, name, links, say) : "", say, W, H);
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
    for (const { o, alpha } of steps)
      this.step(o, alpha, n, say, { w: W, h: H }, words, stones, heads, paths.get(o.h)!);
    for (const o of things.people.values())
      if (o.live && o.at && o.h.dim > 0.3) this.person(o, n, say, W, this.alone(o, things) ? FLOOR : things.apart(o.h));
    this.tags(things, n);
    this.asking.clear();
    this.names(threads, n, say, titled, { w: W, h: H, top }, heads, lot);
    // (after the names: what a thread asks in its own words needs no mark)
    this.edges(n, things, say, { w: W, h: H }, top);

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
    const told = o?.kind === "job" ? toldOf(o.job) : [];
    if (!o || (o.kind !== "person" && !this.missing && !told.length)) return;
    if (o.kind === "job") {
      const [, y] = eye.at(o.h.x + o.h.k * o.x, 0, o.h.z + o.h.k * o.z);
      const said = this.missing ? saidOf(o.job, o.h.id, say).map(([, t, is]): Card["lines"][number] => [t, is]) : [];
      return { title: titleOf(o.job, say), lines: [...said, ...told], y };
    }
    if (o.kind === "person") {
      // (what they do is read at their step, but not its points)
      const job = o.step === null ? undefined : o.h.plot.steps.get(o.step)?.job;
      const does = say.doing[o.key]?.words;
      const more = job ? toldOf(job) : [];
      const cut = job ? this.cut.has(job.id) : this.untold.has(o.key);
      if (!o.at || (!cut && !more.length)) return;
      const lines: Card["lines"] = [[job?.title ?? "", "task"], [cut ? (does ?? "") : ""], ...more];
      return { title: shownName(o.name), lines, y: eye.at(...o.at)[1] };
    }
    const { zone, plot } = o;
    const who = zone.people.map(({ one }) => shownName(one.name)).join(", ");
    const held = zone.held && heldOf(zone.held, say);
    return {
      title: zone.name,
      lines: [
        [plot.route.goal ? say.count(plot.route.done, plot.route.total) : ""],
        [held?.text ?? "", held?.is],
        [who],
        [because(o)],
      ],
      y: eye.at(o.x, 0, o.z)[1],
    };
  }
  /** What the pointer is on has words that are not all there. */
  private missing = false;
  /** The steps whose words are not all there. */
  private cut = new Set<number>();
  /** Who is at no step and whose words are not all there. */
  private untold = new Set<string>();
  /** Where the words of the people on the floor of a thread end. */
  private under = new Map<Thread, number>();
  private used = new Set<string>();
  private put(key: string, l: Label, [x0, y0, x1, y1]: Box, alpha: number) {
    this.used.add(key);
    l.el.style.transform = `translate(${x0.toFixed(1)}px,${y0.toFixed(1)}px)`;
    l.el.style.width = `${(x1 - x0).toFixed(1)}px`;
    l.el.style.height = `${(y1 - y0).toFixed(1)}px`;
    show(l, alpha);
  }

  /**
   * A step and its words, which are one button. What the boss has to know of has them at its right, where the map keeps room
   * for them, in fewer words where that is not enough; any other has its name where there is room for all of it.
   */
  private step(
    o: Block,
    alpha: number,
    n: Now,
    say: Say,
    { w: W, h: H }: Size,
    taken: Box[],
    stones: { o: Block; box: Box }[],
    heads: { o: Person; box: Box }[],
    paths: number[][],
  ) {
    const { h, job: s } = o;
    let [x0, y0, x1, y1] = stoneBox(o, n);
    const l = this.label(`s${s.id}`, o);
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const now = NOW.includes(s.is);
    let [words, at]: [Words | undefined, Box] = [undefined, [0, 0, 0, 0]];
    if (alpha > 0.03) {
      const others = heads.filter((p) => p.o.h !== h || p.o.step !== s.id);
      const free = (b: Box) =>
        !taken.some((q) => overlap(q, b) > 0) &&
        !stones.some((q) => q.o !== o && overlap(q.box, b) > 0) &&
        !others.some((p) => overlap(p.box, b) > 16) &&
        !paths.some(([px, py]) => px > b[0] - 2 && px < b[2] + 2 && py > b[1] + 3 && py < b[3] - 4);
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
      if (now) {
        const wide = o.n.wide || DOES.w * this.k;
        const all: Bit[] = [nameOf(s, say), ...saidOf(s, h.id, say)];
        const ways = [
          () => this.wordsOf(s, h.id, say, wide),
          () => this.lay(all, wide, 2, 1),
          () => this.lay(all, wide, 1, 1),
          () => this.lay(all.slice(0, s.is === "run" ? 1 : 2), wide, 1, 1),
          () => this.lay(all.slice(0, 1), DOES.w * this.k, 2),
        ];
        const spots = o.n.under ? [under, right] : [right, under];
        search: for (const way of ways) {
          const it = way();
          for (const put of spots) {
            const b = put(it);
            if (b[2] > W - 2 || !free(b)) continue;
            [words, at] = [it, b];
            break search;
          }
        }
      } else {
        const text: Bit[] = [["b", titleOf(s, say)]];
        const places: [string, number, number, (w: Words) => Box][] = [
          ["r1", 190, 1, right],
          ["r2", 120, 2, right],
          ["r3", 90, 3, right],
          ["r4", 190, 3, right],
          ["l1", 190, 1, (t) => [x0 - 6 - t.w, my - t.h / 2, x0 - 6, my + t.h / 2]],
          ["l2", 110, 2, (t) => [x0 - 6 - t.w, my - t.h / 2, x0 - 6, my + t.h / 2]],
          ["l3", 84, 3, (t) => [x0 - 6 - t.w, my - t.h / 2, x0 - 6, my + t.h / 2]],
          ["l4", 190, 3, (t) => [x0 - 6 - t.w, my - t.h / 2, x0 - 6, my + t.h / 2]],
        ];
        // (as long as it can it stays where it is)
        const kept = places.find(([key]) => key === l.spot);
        l.spot = undefined;
        for (const [key, wide, rows, put] of kept ? [kept, ...places] : places) {
          const it = this.lay(text, wide * this.k, rows);
          const b = put(it);
          if (!it.whole || b[0] < 4 || b[2] > W - 4 || !free(b)) continue;
          [words, at, l.spot] = [it, b, key];
          break;
        }
      }
      if (words) taken.push([at[0] - 2, at[1], at[2] + 2, at[3]]);
      if (words?.whole && words.bits.length > (now ? saidOf(s, h.id, say).length : 0)) this.cut.delete(s.id);
      else this.cut.add(s.id);
      if (n.hovered === o || (n.hovered?.kind === "person" && n.hovered.step === s.id && n.hovered.h === h))
        this.missing = this.cut.has(s.id);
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
    const w = width - 6;
    const rows = (text: string, size: number, weight = 400) => rowsOf(text, w, (t) => this.width(t, size, weight)).n;
    const held = zone.held && heldOf(zone.held, say);
    const name = this.fit(zone.name, w, most > (held ? 3 : 2) ? 2 : 1, 13, 600);
    const far = route.goal ? say.steps(route.done, route.total) : say.state(zone.standing);
    const bits: Bit[] = [["b", name]];
    let lines = rows(name, 13, 600);
    const said = sayOnce(far, who, held);
    const more = held
      ? this.holding(held, route, said, w, most - lines, 2, say)
      : lines < most
        ? [["span", this.fit(said, w, 1, 12)] as Bit]
        : [];
    lines += more.reduce((a, [, t, is]) => a + rows(t, 12, is === undefined ? 400 : 600), 0);
    bits.push(...more);
    return { bits, lines };
  }
  /**
   * How far a thread is and what holds it up, in so many lines: that has up to `most` of them, and where none is left for
   * how far it is, both are in one.
   */
  private holding(held: Call, route: Route, steps: string, w: number, lines: number, most: number, say: Say): Bit[] {
    const rows = rowsOf(held.text, w, (t) => this.width(t, 12, 600)).n;
    if (steps && lines > Math.min(most, rows))
      return [
        ["span", this.fit(steps, w, 1, 12)],
        ["span", this.fit(held.text, w, Math.min(most, lines - 1), 12, 600, held.word.length), held.is],
      ];
    if (lines < 1) return [];
    const call = this.call(held, route, w, say);
    const text = held.says ? `${call}: ${held.says}` : call;
    if (lines === 1) {
      const whole = [text, call, held.word].find((t) => this.width(t, 12, 600) <= w);
      return [["span", whole ?? this.fit(held.word, w, 1, 12, 600), held.is]];
    }
    return [["span", this.fit(text, w, Math.min(most, lines), 12, 600, call.length), held.is]];
  }
  /** How a thread stands and how far it is, in fewer signs where there is less room. */
  private call(held: Call, { goal, done, total }: Route, w: number, say: Say) {
    if (!goal) return held.word;
    const long = `${held.word} · ${say.far(done, total)}`;
    return this.width(long, 12, 600) <= w ? long : `${held.word} · ${done}/${total}`;
  }
  /** From above: the name of each thread, how far it is and who is there, and what holds it up. */
  private names(
    threads: Thread[],
    n: Now,
    say: Say,
    titled: Thread | null,
    { w: W, h: H, top }: Size & { top: number },
    heads: { o: Person; box: Box }[],
    { beside, w: wide, lines, row }: Lot,
  ) {
    const line = ROW * this.k;
    const boxes = new Map(threads.map((h) => [h, boxOf(rim(h, 16).map(([x, z]) => n.eye.at(x, 0, z)))]));
    const tops = new Map(
      [...boxes].map(([h, b]) => [h, Math.min(b[1], ...heads.filter(({ o }) => o.h === h).map(({ box }) => box[1]))]),
    );
    // (words in one column begin on one line)
    // (nor on somebody who stands at the edge of the map, as far as that is a small step)
    const ends = [...boxes].map(([h, [x0, , x1]]) => {
      const reach = Math.max(...heads.filter(({ o }) => o.h === h).map(({ box }) => box[2] - 4));
      return [(x0 + x1) / 2, clamp(reach, x1, x1 + 20)];
    });
    const close = !!n.all && n.view.s > n.all.s + 0.05;
    for (const h of threads) {
      const { route } = h.plot;
      const { row: folk } = h.to;
      const hidden = folk ? h.zone.front.length - folk.n : 0;
      // (who has their name under them is not named again)
      const flat = h.flat ?? 0;
      const who =
        folk?.named && flat > 0.5
          ? hidden > 0
            ? say.more(hidden)
            : ""
          : (h.called ?? 0) > 0.5
            ? ""
            : h.zone.front.map(({ one }) => shownName(one.name)).join(", ");
      // (come closer, they go to their steps, and the words to the side of the map)
      const alpha = h === titled || n.focus ? 0 : h.dim * (folk?.words ? Math.abs(2 * flat - 1) : 1);
      if (folk?.words && flat > 0.5) {
        const said = this.told(h.zone, route, wide, lines, who, say);
        const [ax, ay] = n.eye.at(h.x + (h.rx ?? folk.x), 0, h.z + (h.rz ?? folk.z));
        const [x, y] = [ax + folk.words[0], ay + folk.words[1]];
        const l = this.label(`h${h.id}`, h);
        this.write(l, `space-zone${beside ? " is-beside" : ""}`, said.bits);
        if (n.hovered === h) this.missing = true;
        const box: Box = [x, y, x + wide - 6, y + said.lines * line];
        const seen = y < top - 4 || (close && (box[2] > W || box[3] > H || x < 0)) ? 0 : alpha;
        if (seen > 0.03) this.words.push(box, ...heads.filter(({ o }) => o.h === h).map(({ box }) => box));
        this.put(`h${h.id}`, l, box, seen);
        continue;
      }
      const [x0, y0, x1, y1] = boxes.get(h)!;
      const held = h.zone.held && heldOf(h.zone.held, say);
      const w = wide - 6;
      const rows = (text: string, size: number, weight: number) =>
        rowsOf(text, w, (t) => this.width(t, size, weight)).n;
      // (its second line is worth less than what holds the thread up)
      const far = route.goal ? say.far(route.done, route.total) : say.state(h.zone.standing);
      // (where there is one line for all, it ends with how far it is: the name gives way for that, but stays a name)
      const own = this.width(h.zone.name, 13, 600);
      const both = held && this.call(held, route, w - own - 8, say);
      const keeps = both && w - this.width(both, 12, 600) - 8 >= Math.min(own, 0.6 * own + 8);
      const end = row && lines === 1 ? (held ? (keeps ? both : held.word) : far) : "";
      const free = end ? w - this.width(end, 12, 600) - 8 : w;
      const name = this.fit(h.zone.name, free, lines > (held ? 3 : 2) ? 2 : 1, 13, 600);
      // (what holds a thread up is read in full where there is any room for it: no other words or map are in its way)
      const reach = beside ? 1.7 * lines * line : 5 * line + 2;
      const alone = threads.every((o) => {
        const [a0, b0, a1, b1] = boxes.get(o)!;
        if (o === h || Math.abs(a0 + a1 - x0 - x1) > (beside ? 80 : a1 - a0 + w)) return true;
        return beside
          ? Math.abs(b0 + b1 - y0 - y1) / 2 > (o.zone.held ? reach : (lines + 0.5) * line)
          : b0 < y1 || tops.get(o)! > y1 + reach;
      });
      const room = beside || y1 + 2 + (lines + 1) * line < H;
      const left = lines + (!row && held && alone && room ? 1 : 0) - rows(name, 13, 600);
      const bits: Bit[] = [["b", name]];
      const all = (far: string) => (who ? `${far} · ${who}` : far);
      const steps = sayOnce(route.goal ? say.steps(route.done, route.total) : far, who, held);
      if (held && !end) bits.push(...this.holding(held, route, steps, w, left, 3, say));
      else if (!held && left > 0) {
        bits.push(["span", this.width(steps, 12) <= w ? steps : this.fit(all(far), w, 1, 12)]);
      }
      if (n.hovered === h) this.missing = true;
      const tall = bits.reduce((a, [tag, t]) => a + (tag === "b" ? rows(t, 13, 600) : rows(t, 12, 600)), 0) * line;
      if (end) bits.push(["span", end, held?.is]);
      const [across, down] = beside
        ? [
            Math.max(...ends.filter(([m]) => Math.abs(m - (x0 + x1) / 2) < 40).map(([, x]) => x)) + 6,
            (y0 + y1 - tall) / 2,
          ]
        : [(x0 + x1 - w) / 2, Math.max(y1, this.under.get(h) ?? 0) + 2];
      // (those of the outer ones stay in the picture)
      const [x, y] = [clamp(across, 2, Math.max(2, W - w - 2)), Math.min(down, H - tall - 2)];
      const key = `h${h.id}`;
      const l = this.label(key, h);
      this.write(l, `space-zone${beside ? " is-beside" : ""}${end ? " is-line" : ""}`, bits);
      // (come closer, a name goes out of the picture with its map: held back at the edge it would lie on somebody)
      const out = close && (down > y + 4 || across > x + (beside ? 4 : w / 2) || x1 < 0 || x0 > W);
      const seen = y < top - 4 || out ? 0 : alpha;
      const box: Box = [x, y, x + w, y + tall];
      if (seen > 0.03) this.words.push(box);
      if (seen > 0.5 && bits.some(([, , is]) => is === "ask")) this.asking.add(h);
      if (row && seen > 0.03) for (const { o, box } of heads) if (o.h === h) this.words.push(box);
      this.put(key, l, box, seen);
    }
  }

  /** What waits for the boss is never out of sight: when it lies outside, a mark at the edge shows the side. */
  private edges(n: Now, things: Things, say: Say, { w: W, h: H }: Size, head: number) {
    // over the map of a thread one mark is enough: which thread, or how many
    const far = n.focus ? [...things.steps()].filter((o) => o.job.is === "ask" && o.h !== n.focus) : [];
    const rooms = [...new Set(far.map((o) => o.h))];
    this.others.style.visibility = rooms.length ? "" : "hidden";
    if (rooms.length) {
      const one = rooms.length === 1 ? rooms[0] : null;
      const text = one ? say.calls(one.zone.name) : say.others(rooms.length);
      // (it leads to the thread it names; of several, to where all of them are seen)
      this.calling = one;
      const w = this.widthAs(this.others, this.fit(text, W - 170 * this.k, 1, 12, 600));
      this.others.style.transform = `translate(${(W - w - 10).toFixed(1)}px,${H < TINY ? H - 32 * this.k : 6}px)`;
    }
    const top = head || 8;
    const placed: Box[] = [];
    // (on the way back to all of them each comes into sight by itself)
    const { view, goal, all } = n;
    const back = !!all && goal.s === all.s && goal.x === all.x && goal.z === all.z;
    const going = back && (Math.abs(view.s - goal.s) > 0.01 || Math.hypot(view.x - goal.x, view.z - goal.z) > 4);
    let i = 0;
    for (const o of things.steps()) {
      if (n.focus || going || o.job.is !== "ask" || this.asking.has(o.h)) continue;
      const at = [o.h.x + o.h.k * o.x, 14 * o.h.k, o.h.z + o.h.k * o.z] as const;
      const [x, y] = n.eye.at(...at);
      const behind = n.eye.behind(...at);
      if (!behind && x > 8 && x < W - 8 && y > top && y < H - 8) continue;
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
      if (placed.some((q) => overlap(q, box) > 0)) continue;
      placed.push(box);
      this.thingOf.set(m, o);
      (m.firstElementChild as SVGElement).style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
      m.style.transform = `translate(${mx.toFixed(1)}px,${my.toFixed(1)}px)`;
      m.style.visibility = "";
      i++;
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

/** What the boss has to know of now: it is in words at the edge of the picture. */
export const NOW: Is[] = ["ask", "bad", "run", "handed"];
/** What is said of a step under its name: who does what there, or what it needs. */
function saidOf(s: Step, thread: number, say: Say): Bit[] {
  if (!NOW.includes(s.is)) return s.who && s.id !== PAST ? [["span", shownName(s.who)]] : [];
  const who = s.who ? shownName(s.who) : "";
  if (s.is === "run") {
    const does = say.doing[personKey(thread, s.who)]?.words;
    return [["span", who ? (does ? `${who}: ${does}` : who) : say.nobody]];
  }
  const call = callOf(s, say);
  const why: Bit[] = s.says && s.says !== s.title ? [["span", s.says]] : [];
  return [["span", who ? `${who} · ${call}` : call, s.is], ...why];
}
/** What holds a thread up: in a word, and with its reason. */
interface Call {
  word: string;
  says: string;
  text: string;
  is: Is | "";
}
function heldOf({ is, says }: Held, say: Say): Call {
  const word = say.held(is);
  return {
    word,
    says,
    text: says ? `${word}: ${says}` : word,
    is: is === "ask" ? "ask" : is === "waits" || is === "handed" ? "" : "bad",
  };
}
/** How far a thread is and who is there; not how it stands where what holds it up says the same word. */
const sayOnce = (far: string, who: string, held: Call | null) =>
  [far === held?.word ? "" : far, who].filter(Boolean).join(" · ");
const callOf = (s: Step, say: Say) => ({ ask: say.asks, bad: say.blocked, handed: say.handed })[s.is as "ask"] ?? "";
const titleOf = (s: Step, say: Say) => (s.id === PAST ? say.past(Number(s.says)) : s.title);
/** Its name, and how many of its points are done while somebody is at it. */
function nameOf(s: Step, say: Say): Bit {
  const points = pointsOf(s);
  return ["b", titleOf(s, say), undefined, points && say.far(points.done, points.total).replace(/ /g, "\u00a0")];
}
/** What the task itself says: what came of it, or what is to come and the points on the way there. */
function toldOf({ outcome, checkpoints = [], result }: Step): Card["lines"] {
  if (result) return [[result]];
  // (of many, those around the first that is open)
  const from = clamp(checkpoints.findIndex((p) => !p.done) - 2, 0, Math.max(0, checkpoints.length - POINTS));
  return [
    ...(outcome ? [[outcome, "outcome"] as [string, string]] : []),
    ...checkpoints
      .slice(from, from + POINTS)
      .map(({ text, done }): [string, string] => [text, done ? "point done" : "point"]),
  ];
}
const spokenOf = (s: Step, say: Say) =>
  [titleOf(s, say), s.who && shownName(s.who), nameOf(s, say)[3], callOf(s, say), s.id === PAST ? "" : s.says]
    .filter(Boolean)
    .join(", ");

function show(l: Label, alpha: number) {
  ease(l, "alpha", alpha, alpha ? 0.09 : 0.05);
  l.el.style.opacity = l.alpha.toFixed(3);
  l.el.style.visibility = l.alpha > 0.01 ? "" : "hidden";
  l.el.style.pointerEvents = alpha > 0.3 ? "" : "none";
}

/** The screen's box around the stone of a step, with the piece that has come off a broken one. */
function stoneBox({ h, job, look, k, x, z }: Block, n: Now): Box {
  const to = (x: number, y: number, z: number) => n.eye.at(h.x + h.k * x, h.k * y, h.z + h.k * z);
  const [w, d] = [53 * k, 30 * k];
  return [...to(x - w, look.top, z - d), ...to(x + w + (job.is === "bad" ? 16 * k : 0), 0, z + d)];
}

/** While all threads are in view: they stand at their step or beside the map, with their name under them. */
export const named = ({ h, shown = 1 }: Person) =>
  (h.called ?? 0) > 0.5 || (!!h.to.row?.named && (h.flat ?? 0) > 0.5 && shown > 0.5);

const corners = ([a, b, c, d]: Box): [number, number][] => [
  [a, b],
  [c, d],
];

/** The screen's box around somebody. */
export function headBox({ at, size, tall = size }: Person, n: Now): Box {
  const [x, y] = n.eye.at(...at!);
  const u = tall * Math.exp(n.view.s);
  return [x - 0.4 * u, y - u, x + 0.4 * u, y];
}
