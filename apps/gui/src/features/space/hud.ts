// What is fixed over the picture: at the top the goal and how far it is, and a card with all there is to read of what the
// pointer is on, where that has no room at its place. A map is drawn in the room under the heading.
import type { Zone } from "./model";
import type { Say } from "./names";
import type { Route } from "./plan";
import { short, widthOf } from "./text";
import type { Thread } from "./things";

const BACK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5"/></svg>';
/** (space.css has the same measures) */
const [SIDE, EDGE, LINE] = [16, 8, 16];

export interface Card {
  title: string;
  lines: [text: string, kind?: string][];
  /** Where on the panel it is about: the card keeps to the other side. */
  y: number;
}

/** In a panel lower than this the way back, the goal and how far it is are one line. */
export const TINY = 260;

export const make = <K extends keyof HTMLElementTagNameMap>(tag: K, name: string, parent: HTMLElement) => {
  const el = document.createElement(tag);
  el.className = name;
  if (el instanceof HTMLButtonElement) el.type = "button";
  parent.append(el);
  return el;
};

export class Hud {
  private head: HTMLElement;
  readonly back: HTMLButtonElement;
  readonly title: HTMLElement;
  private count: HTMLElement;
  private why: HTMLElement;
  private card: HTMLElement;
  private said = "";
  private read = "";
  private font = "";
  private k = 1;
  /** How much of the picture's top it covers now. */
  top = 0;

  constructor(private host: HTMLElement) {
    this.head = make("div", "space-head", host);
    this.back = make("button", "space-back", this.head);
    const goal = make("div", "space-goal", this.head);
    this.title = make("b", "", goal);
    this.count = make("span", "", goal);
    this.why = make("p", "space-why", this.head);
    this.card = make("div", "space-card", host);
    this.card.hidden = true;
  }
  measure(font: string, k: number) {
    [this.font, this.k, this.said] = [font, k, ""];
  }
  private width(text: string, size = 12, weight = 400) {
    return widthOf(text, `${weight} ${size * this.k}px ${this.font}`);
  }
  private heading({ goal, name }: Zone, route: Route, because: string, say: Say, W: number, H: number, back: boolean) {
    const text = (route.total && goal) || name;
    const tiny = H < TINY;
    const count = route.total && goal !== null ? (tiny ? say.steps : say.count)(route.done, route.total) : "";
    const wide = W - 2 * SIDE - this.width(count) - 12;
    const whole = short(text, wide, 1, (t) => this.width(t, 14, 600)) === text;
    const rows = whole || H < 420 ? 1 : 2;
    return {
      ...{ text, count, rows, tiny },
      height: tiny ? 32 * this.k : (back ? 32 : 10) + (rows * 20 + (because ? LINE : 0)) * this.k + 4,
    };
  }
  /** What it takes from a panel above and below the map of a thread. */
  room(zone: Zone, route: Route, because: string, say: Say, W: number, H: number, back: boolean) {
    // (who stands at the goal is taller than the map is deep there)
    return { top: this.heading(zone, route, because, say, W, H, back).height + 16, low: EDGE };
  }

  draw(h: Thread | null, back: boolean, because: string, say: Say, W: number, H: number) {
    const head = h ? this.heading(h.zone, h.plot.route, because, say, W, H, back) : undefined;
    this.top = head?.height ?? (back ? 36 : 0);
    const says = JSON.stringify([say.back, back, head, because, W, H]);
    const tiny = H < TINY;
    if (says === this.said) return;
    this.said = says;
    this.host.toggleAttribute("data-head", back || !!h);
    this.host.toggleAttribute("data-tiny", tiny && !!h);
    this.host.style.setProperty("--space-head", `${this.top + 10}px`);
    this.back.hidden = !back;
    this.back.innerHTML = BACK;
    if (tiny && h) this.back.setAttribute("aria-label", say.back);
    else {
      this.back.removeAttribute("aria-label");
      this.back.append(say.back);
    }
    this.title.textContent = head?.text ?? "";
    this.title.style.setProperty("--space-rows", String(head?.rows ?? 1));
    this.count.textContent = head?.count ?? "";
    this.why.textContent = tiny ? "" : because;
  }
  /** Whether what it says of the goal is that something is blocked. */
  stuck(is: boolean) {
    if (is !== (this.why.dataset.is === "bad")) this.why.dataset.is = is ? "bad" : "";
  }
  /** Shows the card of what the pointer is on, or none. */
  point(card: Card | undefined, W: number, H: number) {
    const low = !!card && card.y > (this.top + H) / 2;
    const read = card ? JSON.stringify([card.title, card.lines, low, low && this.top, W, H]) : "";
    if (read === this.read) return;
    this.read = read;
    this.card.hidden = !card;
    if (!card) return;
    this.card.style.top = low ? `${this.top + 6}px` : "";
    this.card.style.bottom = low ? "" : `${EDGE}px`;
    this.card.replaceChildren(
      ...[[card.title] as [string, string?], ...card.lines]
        .filter(([text]) => text)
        .map(([text, kind], i) => {
          const el = Object.assign(document.createElement(i ? "p" : "b"), { textContent: text });
          if (kind) el.dataset.is = kind;
          return el;
        }),
    );
  }
}
