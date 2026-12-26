// The words in the space: from far the threads, closer by the people and tasks. They are buttons over the picture,
// put where there is room for them at every picture; what finds none stays away.
import { shownName } from "../../lib/format";
import type { Standing } from "../../lib/threads";
import { type Box, boxOf, clamp, LOW, mix, overlap, rim, smooth } from "./camera";
import { BLOCK, COL, ROW } from "./layout";
import type { Link } from "./model";
import { ease } from "./motion";
import { short, widthOf } from "./text";
import type { Block, Now, Person, Thing, Things, Thread } from "./things";

/** What the words say, in the boss's language. */
export interface Say {
  /** What somebody does now, by name. */
  steps: Record<string, string>;
  back: string;
  asks: string;
  working(n: number): string;
  asking(n: number): string;
  failed(n: number): string;
  state(standing: Standing): string;
  done(n: number): string;
  after(name: string): string;
  waits(thread: string): string;
  holds(thread: string): string;
  shares(files: number, thread: string): string;
}
interface Label {
  el: HTMLButtonElement;
  alpha: number;
  says: string;
  thing: Thing;
}
type Bit = [tag: string, text: string, kind?: string];

const HEAD = 48;
const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l5 5-5 5"/></svg>';
const BACK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5"/></svg>';

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, name: string, parent: HTMLElement) => {
  const el = document.createElement(tag);
  el.className = name;
  if (el instanceof HTMLButtonElement) el.type = "button";
  parent.append(el);
  return el;
};

export class Names {
  private labels = new Map<string, Label>();
  private marks: HTMLButtonElement[] = [];
  private thingOf = new WeakMap<Element, Thing>();
  private box: HTMLElement;
  private head: HTMLElement;
  readonly back: HTMLButtonElement;
  private title: HTMLElement;
  private why: HTMLElement;
  private font = "";
  /** Where the words of the last picture stand. */
  words: Box[] = [];
  /** And the heads of the people one sees from near. */
  heads: Box[] = [];
  /** The app's text size: 1 is its usual one. */
  private k = 1;

  constructor(private host: HTMLElement) {
    this.box = make("div", "space-names", host);
    this.head = make("div", "space-head", host);
    this.back = make("button", "space-back", this.head);
    const words = make("div", "space-title", this.head);
    this.title = make("b", "", words);
    this.why = make("span", "", words);
  }
  /** What a word stands for. */
  of(el: Element | null): Thing | null {
    const button = el?.closest("button");
    return (button && this.thingOf.get(button)) ?? null;
  }
  isMark(el: Element | null) {
    return !!el?.closest(".space-mark");
  }
  private width(text: string, size: number, weight = 400) {
    return widthOf(text, `${weight} ${size * this.k}px ${this.font}`);
  }
  private fit(text: string, width: number, lines: number, size: number, weight = 400) {
    return short(text, width, lines, (t) => this.width(t, size, weight));
  }
  private label(key: string, thing: Thing): Label {
    let l = this.labels.get(key);
    if (!l) {
      l = { el: make("button", "", this.box), alpha: 0, says: "", thing };
      l.el.style.visibility = "hidden";
      this.labels.set(key, l);
    }
    l.thing = thing;
    this.thingOf.set(l.el, thing);
    return l;
  }
  private write(l: Label, name: string, bits: Bit[], tip: string) {
    const says = JSON.stringify([name, bits, tip]);
    if (l.says === says) return;
    l.says = says;
    l.el.className = name;
    l.el.replaceChildren(
      ...bits.map(([tag, text, kind]) => {
        const el = document.createElement(tag);
        el.textContent = text;
        if (kind) el.dataset.is = kind;
        return el;
      }),
    );
    l.el.toggleAttribute("data-tip", !!tip);
    if (tip) l.el.setAttribute("aria-description", tip);
    else l.el.removeAttribute("aria-description");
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

  draw(
    n: Now,
    things: Things,
    links: Link[],
    say: Say,
    size: { w: number; h: number },
    titled: Thread | null,
    back: boolean,
  ) {
    const { w: W, h: H } = size;
    const at = (x: number, y: number, z: number) => n.eye.at(x, y, z);
    const scale = Math.exp(n.view.s);
    const style = getComputedStyle(this.title);
    this.font = style.fontFamily || "sans-serif";
    this.k = (parseFloat(style.fontSize) || 13) / 13;
    const line = 18 * this.k;
    const taken: Box[] = [[0, H - 4, W, H]];

    // the heading: the thread looked at, and the way back to all of them
    const reason = titled ? this.because(titled, things, links, say) : "";
    this.host.toggleAttribute("data-head", back || !!titled);
    this.back.hidden = !back;
    if (this.back.dataset.says !== say.back) {
      this.back.innerHTML = BACK;
      this.back.append(say.back);
      this.back.dataset.says = say.back;
    }
    const name = titled?.zone.name ?? "";
    if (this.title.textContent !== name) this.title.textContent = name;
    if (this.why.textContent !== reason) this.why.textContent = reason;
    if (back || titled) taken.push([0, 0, W, HEAD]);

    const used = new Set<string>();
    this.words = [];
    this.heads = [];
    const free = (b: Box) => b[0] >= 0 && b[2] <= W && b[1] >= 0 && b[3] < H && !taken.some((q) => overlap(q, b) > 30);
    const put = (key: string, l: Label, x: number, y: number, w: number, h: number, alpha: number, edge = 0) => {
      used.add(key);
      const box: Box = [x + edge, y, x + w - edge, y + h];
      const ok = alpha > 0.03 && free(box);
      if (ok) {
        taken.push(box);
        this.words.push(box);
        l.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
        l.el.style.width = `${w.toFixed(1)}px`;
      }
      show(l, ok ? alpha : 0);
    };

    this.edges(n, things, say, size, back || !!titled, taken);

    // where people and blocks are drawn: no word lies over another one's
    const { slots } = things;
    const solid: { o: Thing; box: Box }[] = [];
    for (const { o, person } of slots) {
      if (o.kind === "job") solid.push({ o, box: blockBox(o, n) });
      if (person?.at && !person.trip) {
        const box = headBox(person, n);
        solid.push({ o, box });
        if (person.h.open > 0.6) this.heads.push(box);
      }
    }
    const leads = [...things.people.values()].filter((p) => p.live && p.at && p.place.startsWith("lead"));
    for (const o of leads) if (!o.trip) solid.push({ o, box: headBox(o, n) });

    const heads = leads.filter((o) => !o.trip).map((o) => headBox(o, n));
    const [slim, low] = [W < 480, H < LOW];
    const threads = [...things.threads.values()].filter((h) => h.live);
    const tight = threads.length > 5 || slim || low;
    const count = (h: Thread, does: string) =>
      [...h.zone.slots.map((s) => s.one), h.zone.lead].filter((p) => p?.does === does).length;
    const asksIn = (h: Thread) => h.zone.slots.filter((s) => s.job?.asks || s.one?.does === "ask").length;
    const order = threads
      .map((h) => ({ h, asks: asksIn(h), busy: count(h, "work") + count(h, "stuck") > 0 }))
      .sort(
        (a, b) => +(b.h === n.hovered) - +(a.h === n.hovered) || b.asks - a.asks || +b.busy - +a.busy || b.h.z - a.h.z,
      );
    const whole = !n.focus;
    const lens = n.focus && boxOf(rim(n.focus, 16).map(([x, z]) => at(x, 0, z)));
    const zoned = whole ? threads.map((h) => boxOf(rim(h, 16).map(([x, z]) => at(x, 0, z)))) : [];
    for (const { h, asks, busy } of order) {
      const key = `h${h.id}`;
      const l = this.label(key, h);
      const box = boxOf(rim(h, 16).map(([x, z]) => at(x, 0, z)));
      const ask = n.hovered === h;
      const wide = box[2] - box[0];
      const [working, failed] = [count(h, "work"), count(h, "stuck")];
      const counts = [working, failed, asks].filter(Boolean).length;
      const beside = tight ? counts * 24 : 0;
      const [fx, fy] = at(h.x, 0, h.z + h.d / 2);
      // (in an open thread the words of its front row come first)
      const y = fy + 6 + 26 * smooth(0.6, 1, h.open);
      const long = this.width(h.zone.name, 13, 600) + beside + 10;
      const w =
        low && !ask
          ? Math.min(busy ? 216 : 120, long)
          : ask
            ? Math.min(230, W - 16)
            : slim
              ? clamp(wide + 12, 84, 130)
              : clamp(wide + 10, asks ? 146 : 118, 176);
      const lines = low ? 1 : 2;
      const t = this.fit(h.zone.name, w - (lines === 1 ? beside : 8), lines, 13, 600);
      const why = ask ? this.fit(this.because(h, things, links, say), w, 1, 12) : "";
      const bits: Bit[] = [["b", t]];
      if (tight) {
        if (working) bits.push(["i", String(working), "work"]);
        if (failed) bits.push(["i", String(failed), "bad"]);
        if (asks) bits.push(["i", String(asks), "ask"]);
      } else {
        const words: Bit[] = [];
        if (working) words.push(["span", say.working(working), "work"]);
        if (failed) words.push(["span", say.failed(failed), "bad"]);
        if (asks) words.push(["span", say.asking(asks), "ask"]);
        bits.push(...(words.length ? words : [["span", say.state(h.zone.standing)] as Bit]));
      }
      if (why) bits.push(["em", why]);
      const own = this.width(t, 13, 600);
      const rows = own + beside > w ? 2 : 1;
      const spoken = tight
        ? [working && say.working(working), failed && say.failed(failed), asks && say.asking(asks)]
        : [];
      this.write(
        l,
        `space-zone${tight ? " is-tight" : ""}${counts ? "" : " is-quiet"}`,
        bits,
        t === h.zone.name ? "" : h.zone.name,
      );
      l.el.setAttribute(
        "aria-label",
        [
          h.zone.name,
          ...spoken.filter(Boolean),
          ...bits
            .slice(1)
            .filter(() => !tight)
            .map((b) => b[1]),
        ].join(", "),
      );
      const x = clamp(fx - w / 2, 4, W - w - 4);
      const tall = line * (rows + (tight ? 0 : counts > 1 ? 2 : 1) + (why ? 1 : 0));
      const lost = !ask && Math.abs(x - fx + w / 2) > 40;
      // it may slide a little along that edge to make room for the next name; only the words count, not the box
      const edge = ask ? 0 : Math.max(0, (w - Math.min(w, (own + beside) / rows + 14)) / 2);
      const under = (x: number, y: number): Box => [x + edge, y, x + w - edge, y + tall];
      const over = (list: Box[], x: number, y: number) => list.reduce((n, q) => n + overlap(q, under(x, y)), 0);
      const spots = [0, -10, 10, -20, 20, -30, 30, -40, 40].flatMap((d) =>
        (busy ? [y, box[1] - tall - 2, y + line * 0.8] : [y]).map((y) => ({ x: clamp(x + d, 4, W - w - 4), y })),
      );
      // (one with people at work shows its name, if need be beside it)
      if (busy)
        for (const at of [0.5, 0.2, 0.8]) {
          const y = mix(box[1], box[3], at) - tall / 2;
          for (const x of [box[2] + 4 - edge, box[0] - w - 4 + edge])
            if (x + edge >= 0 && x + w - edge <= W) spots.push({ x, y });
        }
      const best = spots
        .filter(({ x, y }) => free(under(x, y)))
        .map(({ x, y: at }) => ({ x, y: at, cost: over(zoned, x, at) + 3 * over(heads, x, at) + (at === y ? 0 : 200) }))
        .reduce<{ x: number; y: number; cost: number } | null>((a, b) => (a && a.cost <= b.cost + 20 ? a : b), null);
      // (a low picture has no room for the name of a quiet thread over another one)
      const covers = low && !ask && !busy && !!best && best.cost > 60;
      const away = covers || h === titled || lost || (lens && overlap(lens, [x, y, x + w, y + 50]) > 0);
      put(key, l, best?.x ?? x, best?.y ?? y, w, tall, away ? 0 : h.a * (h.dim < 0.5 ? 0.75 : 1), edge);
    }

    // people at their tasks, and tasks nobody is at
    const front = slots
      .filter((s) => s.o.live)
      .sort((a, b) => +asking(b.o) - +asking(a.o) || +(b.o === n.hovered) - +(a.o === n.hovered) || b.o.z - a.o.z);
    for (const { o, person, h } of front) {
      const job = o.kind === "job" ? o : null;
      const key = person ? `p${person.name}` : `t${job!.id}`;
      const alpha = (job ? job.show : o.a) * smooth(0.6, 1, h.open);
      if (alpha < 0.03) continue;
      const l = this.label(key, person ?? o);
      const b = job ? blockBox(job, n) : blockBox({ x: o.x, y: 0, z: o.z, w: BLOCK.w, d: BLOCK.d, top: 0 }, n);
      const top = b[3] + 1;
      const pitch = Math.abs(at(o.x + COL, 0, o.z)[0] - at(o.x, 0, o.z)[0]);
      let w = Math.max(pitch - 8, 58);
      const others = solid.filter((r) => r.o !== o).map((r) => r.box);
      for (const q of others)
        if (q[0] > b[0] + 60 && q[1] < top + 40 && q[3] > top) w = Math.min(w, Math.max(74, q[0] - b[0] - 10));
      if (job?.job.after.length) w = Math.min(w, Math.max(74, at(o.x + 62, 0, o.z + ROW / 2)[0] - b[0] - 8));
      let shift = 2;
      for (const q of others)
        if (q[2] - q[0] < 60 * scale && q[0] < b[0] + 40 && q[2] > b[0] && q[1] < top + 34 && q[3] > top + 12)
          shift = Math.max(shift, q[2] - b[0] + 4);
      // (a word without room beside a head begins under it)
      if (w - shift < 64) shift = 2;
      w = Math.max(64, w - shift + 2);
      if (asking(o)) w = Math.max(w, this.width(say.asks, 12, 500) + 2);
      w = Math.min(w, W - 2 - b[0] - shift);
      // (beside a longer word of the one before it begins a little further on)
      for (const q of taken)
        if (q[0] < b[0] && q[2] > b[0] + shift && q[2] < b[0] + 24 && q[1] < top + 2 * line && q[3] > top) {
          w -= q[2] + 4 - b[0] - shift;
          shift = q[2] + 4 - b[0];
        }
      // (people close beside each other all have a name, and what they do only where it does not take one away)
      const next = Math.min(
        ...slots
          .filter((s) => s.o !== o && s.o.live && s.o.z === o.z && s.o.x > o.x)
          .map((s) => at(s.o.x - BLOCK.w / 2, 0, s.o.z)[0]),
      );
      const close = !!person && !asking(o) && next - b[0] < 66;
      if (close) {
        if (next - b[0] - shift < 48) shift = 2;
        // (narrower than this a name says nothing: then the one in front has it)
        w = Math.max(44, next - b[0] - shift - 4);
      }
      let room = 74;
      for (const q of others)
        if (!(shift > 2 && q[2] <= b[0] + shift) && q[0] < b[0] + w && q[2] > b[0] && q[3] > top + 12)
          room = Math.min(room, q[1] - top - 2);
      const hot = n.hovered === o || (!!person && n.hovered === person);
      const left = b[0] + shift;
      let bits = this.tag(person, job, say, w, room, hot, things);
      // (cut to a few letters it says nothing)
      const cut = close && !hot && bits.some(([tag, t, is]) => tag === "span" && !is && t.endsWith("…"));
      if (person && (cut || !free(this.area(bits, left, top, w, line))))
        bits = this.tag(person, job, say, w, 20, hot, things);
      this.write(l, "space-tag", bits, job && job.job.id > 0 ? job.job.title : "");
      const dim = Math.max(0.4, o.dim);
      put(key, l, left, top, this.ink(bits, w), this.rows(bits, w) * line, alpha * dim * (person?.trip ? 0 : 1));
    }
    for (const p of leads) {
      const key = `p${p.name}`;
      const l = this.label(key, p);
      const [x, y] = at(...p.at!);
      const left = Math.min(x - 24, W - 100);
      const under = solid.filter(({ o, box: q }) => o !== p && q[0] < left + 96 && q[2] > left && q[3] > y + 20);
      const room = Math.min(74, ...under.map(({ box: q }) => q[1] - y - 3));
      let bits = this.tag(p, null, say, 96, room, false, things);
      if (!free(this.area(bits, left, y + 3, 96, line))) bits = this.tag(p, null, say, 96, 20, false, things);
      this.write(l, "space-tag", bits, "");
      // (at the far edge of the thread: the words stand to the left of it when the picture ends)
      const alpha = p.a * smooth(0.7, 1, p.h.open) * (p.trip ? 0 : 1);
      put(key, l, left, y + 3, this.ink(bits, 96), this.rows(bits, 96) * line, alpha);
    }
    // what lies along the far edge
    for (const h of threads) {
      const first = h.zone.done.length && [...things.jobs.values()].find((o) => o.live && o.old && o.h === h);
      const alpha = 0.8 * h.a * smooth(0.7, 1, h.open);
      if (!first || alpha < 0.03) continue;
      const l = this.label(`d${h.id}`, h);
      const text = say.done(h.zone.done.length);
      const w = this.width(text, 12) + 4;
      const [x, y] = at(h.to.x - h.to.w / 2 + 34, 0, h.to.z - h.to.d / 2 + 24);
      this.write(l, "space-tag", [["span", text]], "");
      put(`d${h.id}`, l, Math.max(4, x), y, w, line, alpha);
    }
    // a finished task says its name when it is pointed at
    if (n.hovered?.kind === "job" && n.hovered.old && n.hovered.live) {
      const o = n.hovered;
      const l = this.label(`t${o.id}`, o);
      const t = this.fit(o.job.title, 180, 1, 12);
      const w = this.width(t, 12) + 6;
      const [x, y] = at(o.x, 0, o.z);
      this.write(l, "space-tag", [["span", t]], "");
      put(`t${o.id}`, l, clamp(x - w / 2, 4, W - w - 4), y - 14 - line, w, line, 1);
    }
    for (const [key, l] of this.labels) {
      if (used.has(key)) continue;
      show(l, 0);
      if (l.alpha > 0.01) continue;
      l.el.remove();
      this.labels.delete(key);
    }
  }

  /** How wide the words really are in a place of this width. */
  private ink(bits: Bit[], w: number) {
    return Math.min(
      w,
      3 +
        Math.max(
          ...bits.map(([tag, t, is]) =>
            tag === "b" ? this.width(t, 14, 600) : this.width(t, 12, is === "ask" ? 500 : 400),
          ),
        ),
    );
  }
  private area(bits: Bit[], x: number, y: number, w: number, line: number): Box {
    return [x, y, x + this.ink(bits, w), y + this.rows(bits, w) * line];
  }
  private rows(bits: Bit[], w: number) {
    return bits.reduce((n, [tag, text]) => n + (tag === "span" && this.fit(text, w, 1, 12) !== text ? 2 : 1), 0);
  }
  private tag(p: Person | undefined, o: Block | null, say: Say, w: number, room: number, hot: boolean, things: Things) {
    const asks = o?.job.asks || p?.one.does === "ask";
    const who = p?.name ?? (asks ? o?.job.who : "");
    const title = o && o.job.id > 0 ? o.job.title : "";
    const bits: Bit[] = [];
    // (over the heads of the row in front only the one that matters)
    const only = asks && room < 34;
    if (who && !only) bits.push(["b", this.fit(shownName(who), w, 1, 14, 600)]);
    else if (title && !asks) bits.push(["span", this.fit(title, w, room > 36 ? 2 : 1, 12)]);
    if (asks) bits.push(["span", this.fit(say.asks, w, 1, 12, 500), "ask"]);
    else if (p) {
      // (what it waits for says more than that it waits)
      const first =
        p.one.does === "work" ? undefined : o?.job.after.map((id) => things.jobs.get(id)?.job.who).find(Boolean);
      const step = first ? say.after(shownName(first)) : (say.steps[p.name] ?? "");
      if (step && room > 34)
        bits.push(["span", this.fit(step, w, room > 1.9 * 34 ? 2 : 1, 12), p.one.does === "stuck" ? "bad" : undefined]);
    }
    if (hot && who && title && room > 54) bits.push(["em", this.fit(title, w, 1, 12)]);
    return bits;
  }

  /** What waits for the boss is never out of sight: when it lies outside, a mark at the edge shows the side. */
  private edges(
    n: Now,
    things: Things,
    say: Say,
    { w: W, h: H }: { w: number; h: number },
    head: boolean,
    taken: Box[],
  ) {
    const top = head ? HEAD : 8;
    const placed: Box[] = [];
    let i = 0;
    for (const o of things.jobs.values()) {
      if (!o.live || !o.job.asks) continue;
      const [x, y] = n.eye.at(o.x, 14, o.z);
      const behind = n.eye.behind(o.x, 14, o.z);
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
    const m = make("button", "space-mark", this.box);
    m.innerHTML = ARROW;
    m.append(document.createElement("span"));
    return m;
  }
}

const asking = (o: Block | Person) => o.kind === "job" && o.job.asks;

function show(l: Label, alpha: number) {
  ease(l, "alpha", alpha, alpha ? 0.09 : 0.05);
  l.el.style.opacity = l.alpha.toFixed(3);
  l.el.style.visibility = l.alpha > 0.01 ? "" : "hidden";
  l.el.style.pointerEvents = alpha > 0.3 ? "" : "none";
}

/** The screen's box around a block, or a person's place. */
export function blockBox(o: Pick<Block, "x" | "y" | "z" | "w" | "d" | "top">, n: Now): Box {
  const [w, d] = [o.w / 2, o.d / 2];
  const at = (x: number, z: number) => [n.eye.at(o.x + x, o.y, o.z + z), n.eye.at(o.x + x, o.top, o.z + z)];
  return boxOf([at(-w, -d), at(w, -d), at(-w, d), at(w, d)].flat());
}
export function headBox({ at }: Person, n: Now): Box {
  const [x, y] = n.eye.at(...at!);
  const u = Math.exp(n.view.s);
  return [x - 16 * u, y - 58 * u, x + 16 * u, y];
}
