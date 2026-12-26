// The words in the space: from far the threads, closer by the steps, the goal and the people. They are buttons over the
// picture. A map leaves room for the words of its steps (plan.ts); the name of a thread goes where it finds some.
import { shownName } from "../../lib/format";
import type { Standing } from "../../lib/threads";
import { type Box, boxOf, clamp, overlap, rim, smooth } from "./camera";
import { Hud } from "./hud";
import type { Link } from "./model";
import { ease } from "./motion";
import { type Is, PAST, type Route, type Step } from "./plan";
import { short, widthOf } from "./text";
import type { Block, Now, Person, Thing, Things, Thread } from "./things";

/** What the words say, in the boss's language. */
export interface Say {
  /** What somebody does now, by name. */
  steps: Record<string, string>;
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
}
type Bit = [tag: string, text: string, kind?: string];

/** Words of a step: their size, and how deep a line of them is (plan.ts reckons with it). */
const [SMALL, LINE] = [11.5, 15];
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
  private marks: HTMLButtonElement[] = [];
  private thingOf = new WeakMap<Element, Thing>();
  private box: HTMLElement;
  private hud: Hud;
  /** What lies above the heading and its soft edge: the ways to other threads. */
  private over: HTMLElement;
  private threads: Things["threads"] | null = null;
  private font = "";
  /** Where the words of the last picture stand. */
  words: Box[] = [];
  /** The app's text size: 1 is its usual one. */
  k = 1;

  constructor(private host: HTMLElement) {
    this.box = make("div", "space-names", host);
    this.hud = new Hud(host, (el, thread, step) => {
      const thing = this.threads?.get(thread)?.plot.steps.get(step);
      if (thing) this.thingOf.set(el, thing);
    });
    this.over = make("div", "space-names space-over", host);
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
  }
  get back() {
    return this.hud.back;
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
    for (const h of threads) {
      const near = smooth(0.7, 1, h.open) * h.dim;
      if (near < 0.03) continue;
      for (const o of h.plot.steps.values()) this.step(o, near * o.a, n, say, H);
    }
    for (const o of things.people.values()) if (o.live && o.at && o.h.dim > 0.3) this.person(o, n, say, W);
    this.names(threads, n, things, links, say, { w: W, h: H }, titled, taken);
    this.hint(n, say, { w: W, h: H });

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
  private step(o: Block, alpha: number, n: Now, say: Say, H: number) {
    const { h, job: s, n: at } = o;
    const to = (x: number, y: number, z: number) => n.eye.at(h.x + h.k * x, h.k * y, h.z + h.k * z);
    const [w, d] = [106 * o.k, 60 * o.k];
    let [x0, y0] = to(o.x + o.off - w / 2, o.look.top, o.z - d / 2);
    let [x1, y1] = to(o.x + o.off + w / 2, 0, o.z + d / 2);
    const l = this.label(`s${s.id}`, o);
    const line = LINE * this.k;
    const [x, y] = [to(o.x + at.text, 0, o.z + d / 2)[0] + 7, y1 + 3];
    const now = NOW.includes(s.is);
    const wide = to(o.x + at.wide, 0, o.z + d / 2)[0] - x;
    const name = titleOf(s, say);
    const words = now
      ? tagOf(s, say)
      : at.named && s.is !== "done" && this.fit(name, wide, 2, SMALL) === name
        ? name
        : "";
    this.whole.delete(s.id);
    if (words) {
      if (words === name) this.whole.add(s.id);
      x1 = Math.max(x1, now ? x + this.width(words, SMALL, 600) + 2 : x + wide);
      y1 = y + this.rows(words, wide) * line;
    } else {
      // (a small one is hard to hit: its button is larger)
      const [mx, my, r] = [(x0 + x1) / 2, (y0 + y1) / 2, Math.max(12, (x1 - x0) / 2)];
      [x0, y0, x1, y1] = [mx - r, Math.min(y0, my - 12), mx + r, Math.max(y1, my + 12)];
    }
    this.write(l, `space-step is-${s.is}`, [[now ? "b" : "span", words, s.is]], "", spokenOf(s, say));
    l.el.style.padding = words ? `${Math.max(0, y - y0).toFixed(1)}px 0 0 ${Math.max(0, x - x0).toFixed(1)}px` : "";
    this.put(`s${s.id}`, l, [x0, y0, x1, y1], y1 < 0 || y0 > H ? 0 : alpha);
  }
  /** The steps whose name is there to be read as it is. */
  private whole = new Set<number>();
  private rows(text: string, w: number) {
    if (!text) return 0;
    return [1, 2].find((n) => this.fit(text, w, n, SMALL) === text) ?? 3;
  }

  /** Somebody: their figure opens their window. Who is at no step has their name under it. */
  private person(o: Person, n: Now, say: Say, W: number) {
    const near = smooth(0.7, 1, o.h.open) * o.h.dim * (o.trip ? 0 : 1);
    const box = headBox(o, n);
    const name = shownName(o.name);
    const does = say.steps[o.name] ?? "";
    const key = `p${o.name}`;
    const face = this.label(key, o);
    this.write(face, "space-face", [], does ? `${name}: ${does}` : name, name);
    this.put(key, face, box, near);
    if (o.step !== null) return;
    const l = this.label(`${key}+`, o);
    const w = 92 * this.k;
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
    for (const { h, first } of order) {
      const key = `h${h.id}`;
      const l = this.label(key, h);
      const { route } = h.plot;
      const box = boxOf(rim(h, 16).map(([x, z]) => n.eye.at(x, 0, z)));
      const hot = n.hovered === h;
      const w = clamp(box[2] - box[0] + 8, 128 * this.k, Math.min(240, W - 16));
      const name = this.fit(h.zone.name, w, tight ? 1 : 2, 13, 600);
      const [asks, bad, runs] = first;
      const bits: Bit[] = [["b", name]];
      if (route.goal) bits.push(["span", say.count(route.done, route.total)]);
      const it = asks[0] ?? bad[0] ?? (tight ? undefined : runs[0]);
      if (it?.is === "run") {
        const text =
          runs.length > 1 ? say.working(runs.length) : `${it.who ? `${shownName(it.who)}: ` : ""}${it.title}`;
        bits.push(["span", this.fit(text, w, 2, 12), "run"]);
      } else if (it) bits.push(["span", this.fit(`${callOf(it, say)}: ${it.title}`, w, tight ? 1 : 2, 12), it.is]);
      if (bits.length === 1) bits.push(["span", say.state(h.zone.standing)]);
      const why = hot ? this.because(h, things, links, say) : "";
      if (why) bits.push(["em", this.fit(why, w, 1, 12)]);
      this.write(l, "space-zone", bits, name === h.zone.name ? "" : h.zone.name);
      const rows = bits.reduce(
        (a, [tag, t]) => a + (this.fit(t, w, 1, tag === "b" ? 13 : 12, tag === "b" ? 600 : 400) === t ? 1 : 2),
        0,
      );
      const tall = rows * line;
      const [fx, fy] = n.eye.at(h.x, 0, h.z + h.d / 2);
      const free = (b: Box) => b[1] >= 0 && b[3] < H + 2 && !taken.some((q) => overlap(q, b) > 30);
      const spots = [fy + 2, box[1] - tall - 2, fy - tall].flatMap((y) =>
        [0, -14, 14, -28, 28].map((d): Box => {
          const x = clamp(fx - w / 2 + d, 4, W - w - 4);
          return [x, y, x + w, y + tall];
        }),
      );
      const best = spots.find(free);
      const lost = !hot && Math.abs(clamp(fx, 4, W - 4) - fx) > w / 2;
      const alpha = h === titled || lost || !best ? 0 : h.dim * (n.focus ? 0 : 1);
      if (alpha > 0.03) {
        taken.push(best!);
        this.words.push(best!);
      }
      this.put(key, l, best ?? spots[0], alpha);
    }
  }

  /** The name of the step pointed at, where the picture does not show it whole. */
  private hint(n: Now, say: Say, { w: W, h: H }: Size) {
    const o = n.hovered;
    if (o?.kind !== "job" || o.h.open < 0.5 || this.whole.has(o.id) || NOW.includes(o.job.is)) return;
    const { h, job: s } = o;
    const title = titleOf(s, say);
    const who = s.who ? shownName(s.who) : "";
    const head = s.id === PAST ? "" : [who, callOf(s, say)].filter(Boolean).join(" · ");
    const most = Math.min(230 * this.k, W - 24);
    const rows = [1, 2, 3, 4].find((n) => this.fit(title, most, n, 12) === title) ?? 4;
    const w = rows > 1 ? most : Math.max(this.width(title, 12), this.width(head, 12, 600)) + 2;
    const [x, y] = n.eye.at(h.x + h.k * (o.x + o.off), h.k * o.look.top, h.z + h.k * (o.z - 30 * o.k));
    const [wide, tall] = [w + 18, (rows + +!!head) * 18 * this.k + 12];
    const l = this.label("hint");
    this.write(l, "space-hint", [
      ["b", head],
      ["span", title],
    ]);
    const top = y - tall - 6 < 4 ? y + 60 * o.k * h.k * Math.exp(n.view.s) + 8 : y - tall - 6;
    const left = clamp(x - wide / 2, 4, W - wide - 4);
    this.put("hint", l, [left, top, left + wide, Math.min(H - 2, top + tall)], 1);
    l.el.style.pointerEvents = "none";
  }

  /** What waits for the boss is never out of sight: when it lies outside, a mark at the edge shows the side. */
  private edges(n: Now, things: Things, say: Say, { w: W, h: H }: Size, head: number, taken: Box[]) {
    let free = 10;
    this.host.style.setProperty("--space-mark", "0px");
    const top = head || 8;
    const placed: Box[] = [];
    let i = 0;
    for (const o of things.steps()) {
      if (o.job.is !== "ask") continue;
      const at = [o.h.x + o.h.k * (o.x + o.off), 14 * o.h.k, o.h.z + o.h.k * o.z] as const;
      const [x, y] = n.eye.at(...at);
      const behind = n.eye.behind(...at);
      if (!behind && x > 8 && x < W - 8 && y > top && y < H - 8) continue;
      const m = (this.marks[i] ??= this.mark());
      const [dx, dy] = behind ? [W / 2 - x, Math.abs(y - H / 2) + H] : [x - W / 2, y - H / 2];
      if (m.dataset.says !== say.asks) {
        m.lastElementChild!.textContent = say.asks;
        m.dataset.says = say.asks;
      }
      const w = m.offsetWidth;
      const f = Math.min(
        1,
        (W / 2 - 10 - w / 2) / Math.abs(dx || 1),
        (H / 2 - (dy < 0 ? top + 17 : 23)) / Math.abs(dy || 1),
      );
      // (over the map of a thread it would cover names: there it stands under the heading, in a low picture beside it)
      const low = H < 420;
      const mx = n.focus ? (low ? W - w - 8 : free) : clamp(W / 2 + dx * f - w / 2, 10, W - w - 10);
      const my = n.focus ? (low ? 8 : head + 2) : clamp(H / 2 + dy * f - 13, top + 4, H - 36);
      if (n.focus && (low ? i : mx + w > W - 10)) break;
      if (n.focus && low) this.host.style.setProperty("--space-mark", `${w + 8}px`);
      free += w + 6;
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
const callOf = (s: Step, say: Say) => ({ ask: say.asks, bad: say.blocked, handed: say.handed })[s.is as "ask"] ?? "";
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
  const u = Math.max(size * Math.exp(n.view.s), 15);
  return [x - 0.33 * u, y - 1.2 * u, x + 0.33 * u, y];
}
