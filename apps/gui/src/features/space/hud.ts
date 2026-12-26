// What must always be readable, fixed over the picture: at the top the goal and how far it is, at the bottom what waits for
// the boss, is stuck, runs or was handed in, each with its whole name. A map is drawn in the room between the two.
import { shownName } from "../../lib/format";
import type { Zone } from "./model";
import { callOf, make, NOW, type Say, titleOf } from "./names";
import type { Route, Step } from "./plan";
import { short, widthOf } from "./text";
import type { Thing, Thread } from "./things";

const BACK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5"/></svg>';
/** (space.css has the same measures) */
const [SIDE, EDGE, LINE, ROW] = [16, 8, 16, 8];

interface Item {
  s: Step;
  who: string;
  name: string;
  /** What it needs, and why. */
  why: string;
  height: number;
}
interface List {
  items: Item[];
  /** How many are not shown. */
  rest: number;
  then: string;
  /** How wide the names of the members are. */
  who: number;
  height: number;
}

export class Hud {
  private head: HTMLElement;
  readonly back: HTMLButtonElement;
  readonly title: HTMLElement;
  private count: HTMLElement;
  private ticks: HTMLElement;
  private why: HTMLElement;
  private list: HTMLElement;
  private rows = new Map<number, HTMLButtonElement>();
  private rest: HTMLButtonElement;
  private then: HTMLElement;
  private said = "";
  private font = "";
  private k = 1;
  /** The thread whose whole list is open. */
  private open = 0;
  private shown = 0;
  /** How much of the picture's top it covers now. */
  top = 0;

  /** `means`: what a click on a line is for. */
  constructor(
    private host: HTMLElement,
    private means: (el: Element, thread: number, step: number) => void,
  ) {
    this.head = make("div", "space-head", host);
    this.back = make("button", "space-back", this.head);
    const goal = make("div", "space-goal", this.head);
    this.title = make("b", "", goal);
    this.count = make("span", "", goal);
    this.ticks = make("div", "space-ticks", this.head);
    this.why = make("p", "space-why", this.head);
    this.list = make("div", "space-now", host);
    this.rest = make("button", "space-rest", this.list);
    this.then = make("p", "space-then", this.list);
  }
  measure(font: string, k: number) {
    [this.font, this.k, this.said] = [font, k, ""];
  }
  more(el: Element) {
    if (!this.rest.contains(el)) return false;
    this.open = this.shown;
    this.said = "";
    return true;
  }

  private width(text: string, size = 12, weight = 400) {
    return widthOf(text, `${weight} ${size * this.k}px ${this.font}`);
  }
  private lines(text: string, wide: number, most: number, size: number) {
    let n = 1;
    while (n < most && short(text, wide, n, (t) => this.width(t, size, 600)) !== text) n++;
    return n;
  }
  private heading({ goal, name }: Zone, route: Route, say: Say, W: number, H: number, back: boolean) {
    const text = (route.total && goal) || name;
    const count = route.total && goal !== null ? say.count(route.done, route.total) : "";
    const rows = this.lines(text, W - 2 * SIDE - this.width(count) - 12, H < 420 ? 1 : 2, 14);
    return {
      ...{ text, count, rows },
      height: (back ? 32 : 10) + (rows * 20 + LINE) * this.k + (count ? 11 : 0) + 4,
    };
  }
  private listed(thread: number, route: Route, say: Say, W: number, H: number): List {
    const now = [...route.steps.values()]
      .filter((s) => NOW.includes(s.is))
      .sort((a, b) => NOW.indexOf(a.is) - NOW.indexOf(b.is) || a.id - b.id);
    // (what needs the boss is never among the rest)
    const must = now.filter((s) => s.is === "ask" || s.is === "bad").length;
    const most = this.open === thread ? now.length : Math.max(must, H < 420 ? 2 : 4);
    const seen = now.length === most + 1 ? now : now.slice(0, most);
    const names = seen.map((s) => (s.who ? shownName(s.who) : s.is === "run" ? say.nobody : ""));
    const who = Math.max(0, ...names.map((n) => this.width(n))) + 1;
    const wide = W - 2 * EDGE - 40 - (who > 1 ? who + 10 : 0);
    const items = seen.map((s, i): Item => {
      const why = s.is === "run" ? "" : [callOf(s, say), s.is === "handed" ? "" : s.says].filter(Boolean).join(": ");
      const lines = this.lines(why ? `${s.title}  ${why}` : s.title, wide, 4, 12);
      return { s, who: names[i], name: s.title, why, height: lines * LINE * this.k + ROW };
    });
    const next = route.holds.map((id) => route.steps.get(id)!).find((s) => !NOW.includes(s.is));
    const rest = now.length - seen.length;
    const then = next && H >= 420 ? say.then(next.title) : "";
    const extra = (rest || then ? 1 : 0) * (LINE * this.k + ROW);
    const height = items.reduce((a, b) => a + b.height, extra) + (items.length || extra ? 12 : 0);
    return { items, rest, then, who, height: Math.min(height, H * (this.open === thread ? 0.6 : 0.4)) };
  }
  /** What it takes from a panel above and below the map of a thread. */
  room(zone: Zone, route: Route, say: Say, W: number, H: number, back: boolean) {
    const { height } = this.listed(-1, route, say, W, H);
    return { top: this.heading(zone, route, say, W, H, back).height + 6, low: height ? height + EDGE + 8 : EDGE };
  }

  draw(h: Thread | null, back: boolean, because: string, say: Say, W: number, H: number, at: Thing | null) {
    this.host.toggleAttribute("data-head", back || !!h);
    this.shown = h?.id ?? 0;
    if (this.open !== this.shown) this.open = 0;
    const route = h?.plot.route;
    const held = route?.holds.length ? route.steps.get(route.holds[0]) : undefined;
    const list = h && route ? this.listed(h.id, route, say, W, H) : undefined;
    const head = h && route ? this.heading(h.zone, route, say, W, H, back) : undefined;
    this.top = head?.height ?? (back ? 36 : 0);
    // the step pointed at, where the list does not have it
    const on = at?.kind === "job" && at.h === h ? at.job : undefined;
    const then = on && !list?.items.some(({ s }) => s.id === on.id) ? titleOf(on, say) : (list?.then ?? "");
    for (const [id, el] of this.rows) el.toggleAttribute("data-at", on?.id === id);
    const says = JSON.stringify([
      ...[say.back, back, h?.id, route?.done, route?.total, head, held?.title, held?.is, because, then, list, W, H],
    ]);
    if (says === this.said) return;
    this.said = says;
    this.back.hidden = !back;
    this.back.innerHTML = BACK;
    this.back.append(say.back);
    this.title.textContent = head?.text ?? "";
    this.count.textContent = head?.count ?? "";
    this.ticks.hidden = !head?.count;
    this.ticks.replaceChildren(
      ...Array.from({ length: route?.total ?? 0 }, (_, i) => {
        const tick = document.createElement("i");
        tick.toggleAttribute("data-full", i < route!.done);
        return tick;
      }),
    );
    this.why.textContent = held ? say.held(titleOf(held, say), held.is) : because;
    this.why.dataset.is = held?.is ?? "";
    this.fill(this.shown, list, then, say);
  }
  private fill(thread: number, list: List | undefined, then: string, say: Say) {
    const { items = [], rest = 0, who = 0 } = list ?? {};
    this.list.hidden = !items.length && !then;
    this.list.style.maxHeight = `${list?.height ?? 0}px`;
    this.list.style.setProperty("--space-who", `${who > 1 ? who + 10 : 0}px`);
    const old = this.rows;
    // (a line stays the same button while its step is there: it may have the focus)
    this.rows = new Map(items.map(({ s }) => [s.id, old.get(s.id) ?? make("button", "", this.list)]));
    for (const [id, el] of old) if (!this.rows.has(id)) el.remove();
    items.forEach(({ s, who, name, why }, i) => {
      const el = this.rows.get(s.id)!;
      el.dataset.is = s.is;
      el.replaceChildren(
        ...[
          ["i", who],
          ["b", name],
          ["span", why],
        ].map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: text })),
      );
      this.means(el, thread, s.id);
      if (this.list.children[i] !== el) this.list.insertBefore(el, this.list.children[i]);
    });
    this.rest.hidden = !rest;
    this.rest.textContent = rest ? say.more(rest) : "";
    this.then.hidden = !then;
    this.then.textContent = then;
  }
}
