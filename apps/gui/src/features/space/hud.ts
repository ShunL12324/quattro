// What must always be readable, fixed over the picture: at the top the goal and how far it is, at the bottom what runs,
// is stuck or waits for the boss, each with its whole name. The picture is drawn in the room between the two.
import { shownName } from "../../lib/format";
import type { Zone } from "./model";
import { make, NOW, type Say } from "./names";
import type { Route, Step } from "./plan";
import { short, widthOf } from "./text";
import type { Thing } from "./things";

const BACK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5"/></svg>';
/** (space.css has the same measures) */
const [EDGE, PAD, GAP, LINE] = [8, 10, 6, 17];
const [NARROW, WIDE] = [158, 290];

interface Item {
  s: Step;
  who: string;
  name: string;
  why: string;
}
interface Dock {
  items: Item[];
  columns: number;
  rows: number[];
  width: number;
  height: number;
}
export interface Titled {
  id: number;
  zone: Zone;
  plot: { route: Route };
}

export class Hud {
  private head: HTMLElement;
  readonly back: HTMLButtonElement;
  readonly title: HTMLElement;
  private count: HTMLElement;
  private ticks: HTMLElement;
  private goal: HTMLElement;
  private why: HTMLElement;
  private dock: HTMLElement;
  private said = "";
  private font = "";
  private k = 1;
  /** How much of the picture's top it covers now. */
  top = 0;

  /** `means`: what a click on a word is for. */
  constructor(
    private host: HTMLElement,
    private means: (el: Element, thread: number, step: number) => void,
  ) {
    this.head = make("div", "space-head", host);
    const row = make("div", "space-title", this.head);
    this.back = make("button", "space-back", row);
    this.title = make("b", "", row);
    this.count = make("span", "", row);
    this.ticks = make("div", "space-ticks", this.head);
    this.goal = make("p", "space-goal", this.head);
    this.why = make("p", "space-why", this.head);
    this.dock = make("div", "space-now", host);
  }
  measure(font: string, k: number) {
    [this.font, this.k, this.said] = [font, k, ""];
  }
  private lines(text: string, wide: number, most: number, size: number, weight = 400) {
    const fit = (n: number) =>
      short(text, wide, n, (t) => widthOf(t, `${weight} ${size * this.k}px ${this.font}`)) === text;
    let n = 1;
    while (n < most && !fit(n)) n++;
    return text ? n : 0;
  }
  private heading({ goal }: Zone, route: Route, W: number, H: number) {
    const text = route.total ? (goal ?? "") : "";
    const rows = this.lines(text, W - 2 * PAD - 12, H < 420 ? 1 : 2, 14, 600);
    const height = 38 + (route.total ? 10 : 0) + (rows * 20 + (route.holds.length ? 18 : 0)) * this.k + 6;
    return { text, rows, height };
  }
  private docked(route: Route, say: Say, W: number): Dock {
    const items = [...route.steps.values()]
      .filter((s) => NOW.includes(s.is))
      .sort((a, b) => NOW.indexOf(a.is) - NOW.indexOf(b.is) || a.id - b.id)
      .map((s): Item => {
        const who = s.who ? shownName(s.who) : "";
        const call = { ask: say.asks, bad: say.blocked, handed: say.handed }[s.is as "ask"];
        const [head, does] = call ? [call, who] : [who || say.nobody, say.steps[s.who] ?? ""];
        return { s, who: head, name: s.title, why: s.is === "run" ? does : s.says };
      });
    const room = W - 2 * EDGE - 2 * GAP;
    const columns = Math.max(1, Math.min(items.length, Math.floor(room / (NARROW * this.k))));
    const width = Math.min(room / columns, WIDE * this.k);
    const rows: number[] = [];
    items.forEach(({ s, name, why }, i) => {
      const wide = width - 2 * PAD - 16;
      const lines = 1 + this.lines(name, wide, 2, 12.5, 600) + (s.is === "run" ? +!!why : this.lines(why, wide, 2, 12));
      const r = Math.floor(i / columns);
      rows[r] = Math.max(rows[r] ?? 0, lines * LINE * this.k + 2 * PAD - 6);
    });
    const height = rows.reduce((a, b) => a + b, 0) + (items.length ? 2 * GAP : 0);
    return { items, columns, rows, width, height };
  }
  /** What it leaves of a panel for the map of a thread. */
  room(zone: Zone, route: Route, say: Say, W: number, H: number) {
    const { height } = this.docked(route, say, W);
    return { top: this.heading(zone, route, W, H).height, low: height ? this.most(height, H) + EDGE : 0 };
  }
  private most = (height: number, H: number) => Math.min(height, H * (H < 420 ? 0.36 : 0.42));

  draw(h: Titled | null, back: boolean, because: string, say: Say, W: number, H: number, at: Thing | null) {
    for (const el of this.dock.children)
      (el as HTMLElement).toggleAttribute(
        "data-at",
        at?.kind === "job" && el.getAttribute("data-step") === String(at.id),
      );
    this.host.toggleAttribute("data-head", back || !!h);
    this.back.hidden = !back;
    const route = h?.plot.route;
    const held = route?.holds.length ? route.steps.get(route.holds[0]) : undefined;
    const dock = h && route ? this.docked(route, say, W) : undefined;
    const head = h && route ? this.heading(h.zone, route, W, H) : undefined;
    this.top = head?.height ?? (back ? 44 : 0);
    const says = JSON.stringify([
      ...[say.back, h?.id, h?.zone.name, route?.done, route?.total, head, held?.title, held?.is, because],
      ...[dock?.items.map(({ s, who, name, why }) => [s.id, s.is, who, name, why]), dock?.columns, W, H],
    ]);
    if (says === this.said) return;
    this.said = says;
    this.back.innerHTML = BACK;
    this.back.append(say.back);
    this.title.textContent = h?.zone.name ?? "";
    this.count.textContent = route?.total ? say.count(route.done, route.total) : "";
    this.ticks.hidden = !route?.total;
    this.ticks.replaceChildren(
      ...Array.from({ length: route?.total ?? 0 }, (_, i) => {
        const tick = document.createElement("i");
        tick.toggleAttribute("data-full", i < route!.done);
        return tick;
      }),
    );
    this.goal.textContent = head?.text ?? "";
    this.why.textContent = held ? say.held(held.title, held.is) : because;
    this.why.dataset.is = held?.is ?? "";
    this.fill(h?.id ?? 0, dock, H);
  }
  private fill(thread: number, dock: Dock | undefined, H: number) {
    const el = this.dock;
    el.hidden = !dock?.items.length;
    if (!dock?.items.length) return void el.replaceChildren();
    el.style.height = `${this.most(dock.height, H)}px`;
    el.style.gridTemplateColumns = `repeat(${dock.columns}, ${dock.width}px)`;
    el.style.gridTemplateRows = dock.rows.map((r) => `${r}px`).join(" ");
    // (a button stays the same one while its step is there: it may have the focus)
    const old = new Map([...el.children].map((c) => [(c as HTMLElement).dataset.step, c as HTMLButtonElement]));
    el.replaceChildren(
      ...dock.items.map(({ s, who, name, why }) => {
        const b = old.get(String(s.id)) ?? document.createElement("button");
        b.type = "button";
        b.dataset.step = String(s.id);
        b.dataset.is = s.is;
        b.replaceChildren(
          ...[
            ["i", who],
            ["b", name],
            ["span", why],
          ].flatMap(([tag, text]) => {
            if (!text) return [];
            const line = document.createElement(tag);
            line.textContent = text;
            return [line];
          }),
        );
        this.means(b, thread, s.id);
        return b;
      }),
    );
  }
}
