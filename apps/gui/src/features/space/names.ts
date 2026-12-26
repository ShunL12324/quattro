// The words in the space: from far the threads, closer by the steps, the goal and the people. They are buttons over the
// picture. A map leaves room for the words of its steps (plan.ts); the name of a thread goes where it finds some.
import { shownName } from "../../lib/format";
import type { Standing } from "../../lib/threads";
import { type Box, boxOf, clamp, overlap, rim, smooth } from "./camera";
import { Hud } from "./hud";
import type { Link, Now as Doing } from "./model";
import { ease, put } from "./motion";
import { GOAL, type Is, PAST, type Route, type Step } from "./plan";
import { short, widthOf } from "./text";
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
  working(n: number): string;
  state(standing: Standing): string;
  /** So many of so many steps are finished. */
  count(done: number, total: number): string;
  past(n: number): string;
  /** What comes next on the way that holds up the goal. */
  then(step: string): string;
  more(n: number): string;
  /** So many other threads wait for the boss. */
  others(n: number): string;
  /** What holds up the goal. */
  held(step: string, is: Is): string;
  waits(thread: string): string;
  holds(thread: string): string;
  shares(files: number, thread: string): string;
}
interface Label {
  el: HTMLElement;
  alpha: number;
  says: string;
  /** How far its words stand from their usual place, and where they go. */
  dx?: number;
  to?: number;
  /** Which of the places for a name it has. */
  spot?: string;
}
type Bit = [tag: string, text: string, kind?: string];

/** Words of a step: their size, and how deep a line of them is (plan.ts reckons with it). */
const [SMALL, LINE] = [12, 16];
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
  private threads: Things["threads"] | null = null;
  private font = "";
  private wide = new WeakMap<HTMLElement, { text: string; w: number }>();
  /** Where the words of the last picture stand. */
  words: Box[] = [];
  /** The app's text size: 1 is its usual one. */
  k = 1;

  constructor(host: HTMLElement) {
    this.box = make("div", "space-names", host);
    this.hud = new Hud(host, (el, thread, step) => {
      const thing = this.threads?.get(thread)?.plot.steps.get(step);
      if (thing) this.thingOf.set(el, thing);
    });
    this.over = make("div", "space-names space-over", host);
    this.others = this.mark();
  }
  /** What a word stands for. */
  of(el: Element | null): Thing | null {
    const button = el?.closest("button");
    return (button && this.thingOf.get(button)) ?? null;
  }
  /** The app's letters, as they are now. */
  measure() {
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
  /** Opens the rest of the list, when that is what was pressed. */
  more(el: Element) {
    return this.hud.more(el);
  }
  /** Closes it again; whether it was open. */
  less() {
    return this.hud.less();
  }
  opened(thread: number) {
    return this.hud.opened(thread);
  }
  /** What the words at the edges leave of a panel for the map of a thread. */
  room(...of: Parameters<Hud["room"]>) {
    return this.hud.room(...of);
  }
  /** How wide the words by a step are, in pixels, where they are only one line: who is at it, or what it needs. */
  needs({ steps }: Route, say: Say): Map<number, number> {
    return new Map(
      [...steps.values()].flatMap((s) => (NOW.includes(s.is) ? [[s.id, this.width(tagOf(s, say), SMALL, 600)]] : [])),
    );
  }
  private width(text: string, size: number, weight = 400) {
    return widthOf(text, `${weight} ${size * this.k}px ${this.font}`);
  }
  private fit(text: string, width: number, lines: number, size: number, weight = 400) {
    return short(text, width, lines, (t) => this.width(t, size, weight));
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
  private write(l: Label, name: string, bits: Bit[], tip = "", spoken = "") {
    const says = JSON.stringify([name, bits, tip, spoken]);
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
    l.el.toggleAttribute("data-tip", !!tip);
    for (const [k, v] of [
      ["aria-description", tip],
      ["aria-label", spoken],
    ])
      if (v) l.el.setAttribute(k, v);
      else l.el.removeAttribute(k);
  }
  /** Why a thread stands where it does: its strongest tie. */
  private because(h: Thread, things: Things, links: Link[], say: Say) {
    const mine = links.flatMap((l) => {
      const o = things.threads.get(l.a === h.id ? l.b : l.a);
      return (l.a === h.id || l.b === h.id) && o?.live ? [{ ...l, name: o.zone.name }] : [];
    });
    const waits = mine.find((l) => l.waits === h.id);
    if (waits) return say.waits(waits.name);
    const holds = mine.find((l) => l.waits !== undefined);
    if (holds) return say.holds(holds.name);
    const most = mine.filter((l) => l.files).sort((a, b) => b.files - a.files)[0];
    return most ? say.shares(most.files, most.name) : "";
  }

  draw(n: Now, things: Things, links: Link[], say: Say, { w: W, h: H }: Size, titled: Thread | null, back: boolean) {
    const taken: Box[] = [[0, H - 4, W, H]];
    this.threads = things.threads;
    this.hud.draw(titled, back, titled ? this.because(titled, things, links, say) : "", say, W, H, n.hovered);
    const top = this.hud.top;
    if (top) taken.push([0, 0, W, top]);
    this.used = new Set();
    this.words = [];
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
    if (this.hud.low) words.push([0, H - this.hud.low, W, H]);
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
    this.names(threads, n, things, links, say, { w: W, h: H }, titled, taken, seen);

    for (const [key, l] of this.labels) {
      if (this.used.has(key)) continue;
      show(l, 0);
      if (l.alpha > 0.01) continue;
      l.el.remove();
      this.labels.delete(key);
    }
  }
  private used = new Set<string>();
  private put(key: string, l: Label, [x0, y0, x1, y1]: Box, alpha: number) {
    this.used.add(key);
    l.el.style.transform = `translate(${x0.toFixed(1)}px,${y0.toFixed(1)}px)`;
    l.el.style.width = `${(x1 - x0).toFixed(1)}px`;
    l.el.style.height = `${(y1 - y0).toFixed(1)}px`;
    show(l, alpha);
  }

  /** A step: its plate, and in front of it who is there, or its name where all of it has room. They are one button. */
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
    const line = LINE * this.k;
    let words = NOW.includes(s.is) ? tagOf(s, say) : "";
    const wide = this.width(words, SMALL, 600);
    // (beside the path that comes to it from the front; in the middle where there is none)
    const aside = o.n.down.length ? 7 : -wide / 2;
    let x = to(o.x, 0, o.z + d / 2)[0] + aside;
    const y = y1 + 3;
    if (words && alpha > 0.03) {
      // on a small map there is less room than words: they move along their plate, and what the boss has to know of
      // goes before a name; that one is left out where there is no place for it
      const reach = Math.min(wide, x1 - x0) / 2;
      const moves = [0];
      for (let i = 6; i < wide; i += 6) moves.push(-i, i);
      const others = heads.filter((p) => p.o.h !== h || p.o.step !== s.id);
      const at = (dx: number): Box => [x + dx - 2, y + 2, x + dx + wide + 2, y + line - 2];
      const free = (dx: number) => {
        const b = at(dx);
        return (
          (!dx || (Math.min(b[2], x1) - Math.max(b[0], x0) >= reach && b[0] >= 2 && b[2] <= W - 2)) &&
          !taken.some((q) => overlap(q, b) > 0) &&
          !others.some((p) => overlap(p.box, b) > 16)
        );
      };
      const clear = (dx: number) => {
        const b = at(dx);
        return free(dx) && !paths.some(([px, py]) => px > b[0] - 3 && px < b[2] + 3 && py > b[1] && py < b[3]);
      };
      const kept = l.to === undefined ? moves : [l.to, ...moves];
      const move = kept.find(clear) ?? kept.find(free);
      if (move === undefined) words = "";
      else taken.push(at(move));
      l.to = move;
      // (a word that comes stands where it belongs, one that is there goes there)
      if (l.dx === undefined || move === undefined) put(l, "dx", move ?? 0);
      x += ease(l, "dx", move ?? 0, 0.12);
    }
    if (words) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x + wide + 2);
      y1 = y + line;
    } else {
      // (a small one is hard to hit: its button is larger)
      const [mx, my, r] = [(x0 + x1) / 2, (y0 + y1) / 2, Math.max(12, (x1 - x0) / 2)];
      [x0, y0, x1, y1] = [mx - r, Math.min(y0, my - 12), mx + r, Math.max(y1, my + 12)];
    }
    this.write(l, `space-step is-${s.is}`, [["b", words, s.is]], "", spokenOf(s, say));
    l.el.style.padding = words ? `${Math.max(0, y - y0).toFixed(1)}px 0 0 ${Math.max(0, x - x0).toFixed(1)}px` : "";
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
    this.write(face, "space-face", [], does ? `${name}: ${does}` : name, name);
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
    things: Things,
    links: Link[],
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
        const first = (["ask", "bad", "run"] as const).map((is) => steps.filter((s) => s.is === is));
        return { h, first, rank: first.findIndex((l) => l.length) };
      })
      .sort((a, b) => +(b.h === n.hovered) - +(a.h === n.hovered) || ((a.rank + 9) % 9) - ((b.rank + 9) % 9));
    const maps = new Map(threads.map((h) => [h, boxOf(rim(h, 16).map(([x, z]) => n.eye.at(x, 0, z)))]));
    for (const { h, first } of order) {
      const key = `h${h.id}`;
      const l = this.label(key, h);
      const { route } = h.plot;
      const box = boxOf(rim(h, 16).map(([x, z]) => n.eye.at(x, 0, z)));
      const hot = n.hovered === h;
      const [asks, bad, runs] = first;
      const it = asks[0] ?? bad[0] ?? (tight ? undefined : runs[0]);
      // (what is stuck or asks stays in one line where it can)
      const call = it && it.is !== "run" ? `${callOf(it, say)}: ${it.title}` : "";
      const w = clamp(
        Math.max(box[2] - box[0] + 8, this.width(call, 12, 600) + 4),
        128 * this.k,
        Math.min(260 * this.k, W - 16),
      );
      const name = this.fit(h.zone.name, w, tight ? 1 : 2, 13, 600);
      let bits: Bit[] = [["b", name]];
      if (route.goal) bits.push(["span", say.count(route.done, route.total)]);
      if (it?.is === "run") {
        const text =
          runs.length > 1 ? say.working(runs.length) : `${it.who ? `${shownName(it.who)}: ` : ""}${it.title}`;
        bits.push(["span", this.fit(text, w, 2, 12), "run"]);
      } else if (it) bits.push(["span", this.fit(call, w, tight ? 1 : 2, 12, 600), it.is]);
      if (bits.length === 1) bits.push(["span", say.state(h.zone.standing)]);
      const why = hot ? this.because(h, things, links, say) : "";
      if (why) bits.push(["em", this.fit(why, w, 1, 12)]);
      const tip = name === h.zone.name ? "" : h.zone.name;
      const rowsOf = (list: Bit[]) =>
        list.reduce(
          (a, [tag, t]) => a + (this.fit(t, w, 1, tag === "b" ? 13 : 12, tag === "b" ? 600 : 400) === t ? 1 : 2),
          0,
        );
      const [fx, fy] = n.eye.at(h.x, 0, h.z + h.d / 2);
      const [mx, my] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
      const spotsFor = (list: Bit[]) => {
        const tall = rowsOf(list) * line;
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
          const row: Box = [x - half, y, x + half, (y += rowsOf([bit]) * line)];
          return heads.some((q) => overlap(q, row) > 0);
        });
      };
      // (what waits for the boss is said, also where it takes some of a map)
      const clear = (s: Spot, part = 0.3) => free(s) && over(s) < 128 * line * part;
      const least = bits.filter(([, , is]) => is !== "run");
      const urgent = least.filter(([tag, , is]) => tag === "b" || is === "ask" || is === "bad");
      const ways = hot ? [bits] : [bits, least, urgent, least.slice(0, 1)];
      let best: Spot | undefined;
      let rest: { spot: Spot; bits: Bit[]; cost: number } | undefined;
      for (const list of ways) {
        const spots = spotsFor(list);
        // (while it moves it stays on its side as long as it can)
        best =
          spots.find((s) => s.key === l.spot && clear(s, asks.length && list !== bits ? 0.7 : 0.3)) ??
          spots.find((s) => !s.key.startsWith("in") && clear(s, asks.length && list !== bits ? 0.7 : 0.3));
        // (that it waits for the boss is the last to go: before that it lies on the floor of another thread)
        if (!best && asks.length && list === urgent) {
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
      this.write(l, "space-zone", bits, tip);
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
      const text = one ? say.held(rooms[0].zone.name, "ask") : say.others(rooms.length);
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
/** The one line by such a step. */
const tagOf = (s: Step, say: Say) =>
  s.is === "run" || s.is === "handed" ? (s.who ? shownName(s.who) : say.nobody) : callOf(s, say);
export const callOf = (s: Step, say: Say) =>
  ({ ask: say.asks, bad: say.blocked, handed: say.handed })[s.is as "ask"] ?? "";
export const titleOf = (s: Step, say: Say) => (s.id === PAST ? say.past(Number(s.says)) : s.title);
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
