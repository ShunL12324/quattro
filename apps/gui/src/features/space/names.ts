// The words in the space: from far the threads, closer by the steps, the goal and the people. They are buttons over the
// picture. A map leaves room for the words of its steps (plan.ts); all others go where they find some, and what found none
// or was cut is read in the card of what the pointer is on (hud.ts).
import { shownName } from "../../lib/format";
import type { Standing } from "../../lib/threads";
import { type Box, boxOf, clamp, overlap, rim, smooth } from "./camera";
import { type Card, Hud } from "./hud";
import { type Held, type Link, type Now as Doing, personKey } from "./model";
import { ease } from "./motion";
import { BESIDE, GOAL, type Is, type Need, PAST, type Route, type Step } from "./plan";
import { rowsOf, short, widthOf } from "./text";
import { type Block, LEAST, type Now, type Person, type Thing, type Things, type Thread } from "./things";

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
}
interface Label {
  el: HTMLElement;
  alpha: number;
  says: string;
  /** Which of the places for a name it has. */
  spot?: string;
}
type Bit = [tag: string, text: string, kind?: string];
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
const [NAME, SAID] = [3, 3];
/** What somebody does changes all the time: it has always the same room, so that nothing moves for it. */
const DOES = { w: 132, n: 2 };
const MOST = 4000;
const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l5 5-5 5"/></svg>';

export const make = <K extends keyof HTMLElementTagNameMap>(tag: K, name: string, parent: HTMLElement) => {
  const el = document.createElement(tag);
  el.className = name;
  if (el instanceof HTMLButtonElement) el.type = "button";
  parent.append(el);
  return el;
};

type Size = { w: number; h: number };

export class Names {
  private labels = new Map<string, Label>();
  /** What other threads ask, while one is looked at. */
  private others: HTMLButtonElement;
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
    return this.hud.back.contains(el) || this.others.contains(el);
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
      if (s.is !== "run") return { w, h };
      const name = this.lay([["b", s.title]], wide, NAME);
      return { w: Math.max(name.w, Math.min(wide, DOES.w * this.k)), h: name.h + DOES.n * LINE * this.k };
    };
  }
  /** What stands by a step where there is all the room for it. */
  private wordsOf(s: Step, thread: number, say: Say, wide: number) {
    return this.lay([["b", titleOf(s, say)], ...saidOf(s, thread, say)], wide, NAME, s.is === "run" ? DOES.n : SAID);
  }
  /** Bits under one another, each in a few lines at most. */
  private lay(bits: Bit[], wide: number, name: number, said = SAID): Words {
    const key = `${wide.toFixed(1)}/${name}/${said}/${bits.map((b) => b.join("|")).join("/")}`;
    let out = this.laid.get(key);
    if (out) return out;
    out = { bits: [], w: 0, h: 0, whole: true };
    for (const [tag, text, kind] of bits) {
      const weight = tag === "b" || kind === "ask" ? 600 : 400;
      const cut = this.fit(text, wide, tag === "b" ? name : said, SMALL, weight);
      const { n, w } = rowsOf(cut, wide, (t) => this.width(t, SMALL, weight));
      out.bits.push([tag, cut, kind]);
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
  private fit(text: string, width: number, lines: number, size: number, weight = 400) {
    const key = `${width.toFixed(1)}/${lines}/${size}/${weight}/${text}`;
    let out = this.fitted.get(key);
    if (out === undefined) {
      out = short(text, width, lines, (t) => this.width(t, size, weight));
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
        .map(([tag, text, kind]) => {
          const el = document.createElement(tag);
          el.textContent = text;
          if (kind) el.dataset.is = kind;
          return el;
        }),
    );
    if (spoken) l.el.setAttribute("aria-label", spoken);
    else l.el.removeAttribute("aria-label");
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

  draw(n: Now, things: Things, links: Link[], say: Say, { w: W, h: H }: Size, titled: Thread | null, back: boolean) {
    const taken: Box[] = [[0, H - 4, W, H]];
    const why = (h: Thread) =>
      this.because(h.id, (id) => (things.threads.get(id)?.live ? things.threads.get(id)!.zone.name : undefined), links, say);
    this.hud.draw(titled, back, titled ? why(titled) : "", say, W, H);
    const top = this.hud.top;
    if (top) taken.push([0, 0, W, top]);
    this.used = new Set();
    this.words = [];
    this.missing = false;
    this.edges(n, things, say, { w: W, h: H }, top, taken);

    const threads = [...things.threads.values()].filter((h) => h.live);
    const rank = (o: Block) => (NOW.indexOf(o.job.is) + 9) % 9;
    const steps = threads
      .flatMap((h) => {
        const near = smooth(0.7, 1, h.open) * h.dim;
        return near < 0.03 ? [] : [...h.plot.steps.values()].map((o) => ({ o, alpha: near * o.a }));
      })
      .sort((a, b) => rank(a.o) - rank(b.o));
    const people = [...things.people.values()].filter((o) => o.live && o.at && !o.trip && o.h.dim > 0.3);
    const heads = people.map((o) => ({ o, box: headBox(o, n) }));
    const words: Box[] = [[0, 0, W, top]];
    const paths = new Map(
      [...new Set(steps.map(({ o }) => o.h))].map((h) => [
        h,
        h.plot.strong().map(([x, z]) => n.eye.at(h.x + h.k * x, 0, h.z + h.k * z)),
      ]),
    );
    for (const { o, alpha } of steps) this.step(o, alpha, n, say, { w: W, h: H }, words, heads, paths.get(o.h)!);
    for (const o of things.people.values())
      if (o.live && o.at && o.h.dim > 0.3) this.person(o, n, say, W, things.apart(o.h));
    const seen = heads.map((x) => x.box).concat(threads.flatMap((h) => goalBox(h, n)));
    this.names(threads, n, say, { w: W, h: H }, titled, taken, seen);

    this.hud.point(this.card(n, why, say), W, H);

    for (const [key, l] of this.labels) {
      if (this.used.has(key)) continue;
      show(l, 0);
      if (l.alpha > 0.01) continue;
      l.el.remove();
      this.labels.delete(key);
    }
  }
  /** All there is to read of what the pointer is on, unless it stands there already. */
  private card({ hovered: o, eye }: Now, because: (h: Thread) => string, say: Say): Card | undefined {
    if (!o || (o.kind !== "person" && !this.missing)) return;
    if (o.kind === "job") {
      const [, y] = eye.at(o.h.x + o.h.k * o.x, 0, o.h.z + o.h.k * o.z);
      return { title: titleOf(o.job, say), lines: saidOf(o.job, o.h.id, say).map(([, text, is]) => [text, is]), y };
    }
    if (o.kind === "person") {
      // (at a step in progress it is read there)
      const job = o.step === null ? undefined : o.h.plot.steps.get(o.step)?.job;
      const does = say.doing[o.key]?.words;
      if (!o.at || (job && !this.cut.has(job.id)) || (!job && o.step === null)) return;
      return { title: shownName(o.name), lines: [[job?.title ?? ""], [does ?? ""]], y: eye.at(...o.at)[1] };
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
    heads: { o: Person; box: Box }[],
    paths: number[][],
  ) {
    const { h, job: s } = o;
    const to = (x: number, y: number, z: number) => n.eye.at(h.x + h.k * x, h.k * y, h.z + h.k * z);
    const [w, d] = [106 * o.k, 60 * o.k];
    let [x0, y0] = to(o.x - w / 2, o.look.top, o.z - d / 2);
    let [x1, y1] = to(o.x + w / 2, 0, o.z + d / 2);
    const l = this.label(`s${s.id}`, o);
    const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const now = NOW.includes(s.is);
    let [words, at]: [Words | undefined, Box] = [undefined, [0, 0, 0, 0]];
    if (alpha > 0.03) {
      const others = heads.filter((p) => p.o.h !== h || p.o.step !== s.id);
      const free = (b: Box) =>
        !taken.some((q) => overlap(q, b) > 0) &&
        !others.some((p) => overlap(p.box, b) > 16) &&
        !paths.some(([px, py]) => px > b[0] - 2 && px < b[2] + 2 && py > b[1] && py < b[3]);
      const right = ({ w, h }: Words): Box => {
        const x = x1 + BESIDE - 2;
        // (more lines than the plate is deep go up from its near edge)
        const y = h < y1 - y0 ? my - h / 2 : y1 - h;
        return [x, y, x + w, y + h];
      };
      if (now) {
        const wide = o.n.wide || DOES.w * this.k;
        const all: Bit[] = [["b", s.title], ...saidOf(s, h.id, say)];
        const ways = [
          () => this.wordsOf(s, h.id, say, wide),
          () => this.lay(all, wide, 2, 1),
          () => this.lay(all, wide, 1, 1),
          () => this.lay(s.is === "run" ? all.slice(0, 1) : all.slice(1), wide, 1, 1),
        ];
        for (const way of ways) {
          const it = way();
          const b = right(it);
          if (!free(b)) continue;
          [words, at] = [it, b];
          break;
        }
      } else {
        const text: Bit[] = [["b", titleOf(s, say)]];
        const places: [string, number, number, (w: Words) => Box][] = [
          ["r1", 190, 1, right],
          ["r2", 120, 2, right],
          ["r3", 90, 3, right],
          ["l1", 190, 1, (t) => [x0 - 6 - t.w, my - t.h / 2, x0 - 6, my + t.h / 2]],
          ["l2", 110, 2, (t) => [x0 - 6 - t.w, my - t.h / 2, x0 - 6, my + t.h / 2]],
          ["l3", 84, 3, (t) => [x0 - 6 - t.w, my - t.h / 2, x0 - 6, my + t.h / 2]],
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
      taken.push([x0, y0, x1, y1]);
      if (words?.whole && words.bits.length > (now ? saidOf(s, h.id, say).length : 0)) this.cut.delete(s.id);
      else this.cut.add(s.id);
      if (n.hovered === o || (n.hovered?.kind === "person" && n.hovered.step === s.id && n.hovered.h === h))
        this.missing = this.cut.has(s.id);
    }
    let pad = "";
    if (words) {
      const [bx, by] = [Math.min(x0, at[0]), Math.min(y0, at[1])];
      pad = `${(at[1] - by).toFixed(1)}px 0 0 ${(at[0] - bx).toFixed(1)}px`;
      [x0, y0, x1, y1] = [bx, by, Math.max(x1, at[2] + 1), Math.max(y1, at[3])];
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
    const near = smooth(0.7, 1, o.h.open) * o.h.dim * (o.trip ? 0 : 1);
    const box = headBox(o, n);
    const name = shownName(o.name);
    const does = say.doing[o.key]?.words ?? "";
    const key = `p${o.key}`;
    const face = this.label(key, o);
    this.write(face, "space-face", [], does ? `${name}: ${does}` : name);
    this.put(key, face, box, near);
    if (o.step !== null) return;
    const l = this.label(`${key}+`, o);
    // (no wider than the way to the one beside them)
    const [a, b] = [0, apart * o.h.k].map((d) => n.eye.at(o.h.x + d, 0, o.h.z)[0]);
    const w = Math.min(120 * this.k, b - a - 10);
    const x = clamp((box[0] + box[2]) / 2 - w / 2, 4, W - w - 4);
    this.write(l, "space-tag", [
      ["b", this.fit(name, w, 1, 13, 600)],
      ["span", this.fit(does, w, 2, 12), o.one.does === "stuck" ? "bad" : undefined],
    ]);
    this.put(`${key}+`, l, [x, box[3] + 2, x + w, box[3] + 2 + (does ? 54 : 18) * this.k], near);
  }

  /** From above: the name of each thread, how far it is, and what is stuck, asks or runs. */
  private names(
    threads: Thread[],
    n: Now,
    say: Say,
    { w: W, h: H }: Size,
    titled: Thread | null,
    taken: Box[],
    heads: Box[],
  ) {
    const line = 18 * this.k;
    const tight = H < 420 || threads.length > 6;
    const order = threads
      .map((h) => {
        const steps = [...h.plot.route.steps.values()];
        const held = h.zone.held && heldOf(h.zone.held, say);
        const rank = held?.is === "ask" ? 0 : held?.is === "bad" ? 1 : steps.some((s) => s.is === "run") ? 2 : 3;
        return { h, held, rank };
      })
      .sort((a, b) => +(b.h === n.hovered) - +(a.h === n.hovered) || a.rank - b.rank);
    const maps = new Map(threads.map((h) => [h, boxOf(rim(h, 16).map(([x, z]) => n.eye.at(x, 0, z)))]));
    for (const { h, held } of order) {
      const key = `h${h.id}`;
      const l = this.label(key, h);
      const { route } = h.plot;
      const box = boxOf(rim(h, 16).map(([x, z]) => n.eye.at(x, 0, z)));
      const hot = n.hovered === h;
      const asks = held?.is === "ask";
      const w = clamp(
        Math.max(box[2] - box[0] + 8, this.width(held?.text ?? "", 12, 600) + 4),
        136 * this.k,
        Math.min(230 * this.k, W - 16),
      );
      const name = this.fit(h.zone.name, w, 2, 13, 600);
      let bits: Bit[] = [["b", name]];
      bits.push(["span", route.goal ? say.far(route.done, route.total) : say.state(h.zone.standing)]);
      const base = bits;
      if (held) bits = [...base, ["span", this.fit(held.text, w, 2, 12, 600), held.is]];
      const short: Bit[] = held ? [...base, ["span", held.word, held.is]] : base;
      const who = h.zone.people.map(({ one }) => shownName(one.name)).join(", ");
      const full: Bit[] = who && !tight ? [...bits, ["em", this.fit(who, w, 1, 12)]] : bits;
      if (hot) this.missing = true;
      const deep = (list: Bit[]) =>
        list.reduce(
          (a, [tag, t]) => a + (this.fit(t, w, 1, tag === "b" ? 13 : 12, tag === "b" ? 600 : 400) === t ? 1 : 2),
          0,
        );
      const [fx, fy] = n.eye.at(h.x, 0, h.z + h.d / 2);
      const [mx, my] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
      const spotsFor = (list: Bit[]) => {
        const tall = deep(list) * line;
        const own = Math.max(...list.map(([tag, t]) => this.width(t, tag === "b" ? 13 : 12, 600))) + 6;
        const wide = Math.min(w, own);
        const spot = (key: string, at: number, y: number) => {
          const x = clamp(at - wide / 2, 4, W - wide - 4);
          return { key, box: [x, y, x + wide, y + tall] as Box };
        };
        const shifts = [0, -14, 14, -28, 28, -42, 42, -60, 60];
        return [
          // (higher above only where that takes no room from the names behind)
          ...[fy + 2, box[1] - tall - 2, ...(H < 250 * this.k ? [] : [box[1] - tall - 14])].flatMap((y, i) =>
            shifts.map((d) => spot(`${i}${d}`, fx + d, y)),
          ),
          ...[box[2] + wide / 2 + 4, box[0] - wide / 2 - 4].map((x, i) => spot(`side${i}`, x, my - tall / 2)),
          ...shifts.map((d) => spot(`in${d}`, mx + d, fy - tall)),
        ];
      };
      type Spot = ReturnType<typeof spotsFor>[number];
      const free = ({ box: b }: Spot) => b[1] >= 0 && b[3] < H + 2 && !taken.some((q) => overlap(q, b) > 30);
      // (never over somebody, and rather not on a map: before that it goes with fewer words)
      const over = ({ box: b }: Spot) =>
        [...maps.values()].reduce((a, q) => a + overlap(q, b), 0) + 12 * heads.reduce((a, q) => a + overlap(q, b), 0);
      // (whether its lines touch somebody: a short one leaves the corners of the box empty)
      const touches = ({ box: b }: Spot, list: Bit[]) => {
        let y = b[1];
        return list.some((bit) => {
          const half = Math.min(b[2] - b[0], this.width(bit[1], bit[0] === "b" ? 13 : 12, 600)) / 2;
          const x = (b[0] + b[2]) / 2;
          const row: Box = [x - half, y, x + half, (y += deep([bit]) * line)];
          return heads.some((q) => overlap(q, row) > 0);
        });
      };
      // (what waits for the boss is said, also where it takes some of a map)
      const clear = (s: Spot, part = 0.3) => free(s) && over(s) < 128 * line * part;
      const urgent: Bit[] = held ? [base[0], ["span", held.word, held.is]] : base.slice(0, 1);
      const ways = [full, bits, short, urgent, base.slice(0, 1)];
      let best: Spot | undefined;
      let rest: { spot: Spot; bits: Bit[]; cost: number } | undefined;
      for (const list of ways) {
        const spots = spotsFor(list);
        // (while it moves it stays on its side as long as it can)
        best =
          spots.find((s) => s.key === l.spot && clear(s, asks && list !== full ? 0.7 : 0.3)) ??
          spots.find((s) => !s.key.startsWith("in") && clear(s, asks && list !== full ? 0.7 : 0.3));
        // (that it waits for the boss is the last to go: before that it lies on the floor of another thread)
        if (!best && asks && list === urgent) {
          const bare = spots.filter((s) => free(s) && !touches(s, list));
          best = bare.find((s) => s.key === l.spot) ?? bare.sort((a, b) => over(a) - over(b))[0];
        }
        if (best) {
          bits = list;
          break;
        }
        for (const spot of spots.filter(free)) {
          const cost = over(spot);
          if (!rest || cost < rest.cost * 0.7) rest = { spot, bits: list, cost };
        }
      }
      if (!best && rest) [best, bits] = [rest.spot, rest.bits];
      l.spot = best?.key;
      this.write(l, "space-zone", bits);
      const lost = !hot && Math.abs(clamp(fx, 4, W - 4) - fx) > w / 2;
      const alpha = h === titled || lost || !best ? 0 : h.dim * (n.focus ? 0 : 1);
      if (alpha > 0.03) {
        taken.push(best!.box);
        this.words.push(best!.box);
      }
      this.put(key, l, best?.box ?? [fx, fy, fx + w, fy + line], alpha);
    }
  }

  /** What waits for the boss is never out of sight: when it lies outside, a mark at the edge shows the side. */
  private edges(n: Now, things: Things, say: Say, { w: W, h: H }: Size, head: number, taken: Box[]) {
    // over the map of a thread one mark is enough: which thread, or how many
    const far = n.focus ? [...things.steps()].filter((o) => o.job.is === "ask" && o.h !== n.focus) : [];
    const rooms = [...new Set(far.map((o) => o.h))];
    this.others.style.visibility = rooms.length ? "" : "hidden";
    if (rooms.length) {
      const one = rooms.length === 1;
      const text = one ? say.calls(rooms[0].zone.name) : say.others(rooms.length);
      const w = this.widthAs(this.others, this.fit(text, W - 170 * this.k, 1, 12, 600));
      this.others.style.transform = `translate(${(W - w - 10).toFixed(1)}px,6px)`;
    }
    const top = head || 8;
    const placed: Box[] = [];
    let i = 0;
    for (const o of things.steps()) {
      if (n.focus || o.job.is !== "ask") continue;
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
      taken.push(box);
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
  const why = s.says && s.says !== s.title ? `${call}: ${s.says}` : call;
  return [["span", who ? `${who} · ${why}` : why, s.is]];
}
/** What holds a thread up: in a word, and with its reason. */
function heldOf({ is, says }: Held, say: Say) {
  const word = say.held(is);
  return {
    word,
    text: says ? `${word}: ${says}` : word,
    is: is === "ask" ? "ask" : is === "waits" || is === "handed" ? "" : "bad",
  };
}
const callOf = (s: Step, say: Say) =>
  ({ ask: say.asks, bad: say.blocked, handed: say.handed })[s.is as "ask"] ?? "";
const titleOf = (s: Step, say: Say) => (s.id === PAST ? say.past(Number(s.says)) : s.title);
const spokenOf = (s: Step, say: Say) =>
  [titleOf(s, say), s.who && shownName(s.who), callOf(s, say), s.id === PAST ? "" : s.says].filter(Boolean).join(", ");

function show(l: Label, alpha: number) {
  ease(l, "alpha", alpha, alpha ? 0.09 : 0.05);
  l.el.style.opacity = l.alpha.toFixed(3);
  l.el.style.visibility = l.alpha > 0.01 ? "" : "hidden";
  l.el.style.pointerEvents = alpha > 0.3 ? "" : "none";
}

/** The screen's box around somebody. */
export function headBox({ at, size }: Person, n: Now): Box {
  const [x, y] = n.eye.at(...at!);
  const u = Math.max(size * Math.exp(n.view.s), LEAST);
  return [x - 0.4 * u, y - u, x + 0.4 * u, y];
}

/** The screen's box around the goal of a thread, or nothing. */
function goalBox(h: Thread, n: Now): Box[] {
  const { end, plan } = h.plot;
  const k = (plan.nodes.get(GOAL)?.k ?? 0) * h.k;
  if (!end || !k) return [];
  const [x, y] = n.eye.at(h.x + h.k * end.x, 0, h.z + h.k * end.z);
  const u = k * Math.exp(n.view.s);
  return [[x - 45 * u, y - 24 * u, x + 45 * u, y + 28 * u]];
}
