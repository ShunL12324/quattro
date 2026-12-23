import { Component, createRef, type ReactNode } from "react";

/** What moves as one: rows by their `data-id`, which outlives a change of group; a group's other lines by its tone. */
const moving = "[data-id], section > :is(h3, .button)";

function idOf(el: HTMLElement) {
  return el.dataset.id ?? `${el.parentElement?.dataset.tone} ${el.tagName}`;
}

interface Before {
  tops: Map<string, number>;
  groups: Map<string, Element | null>;
  focused?: string;
}

/**
 * The home page's column, whose rows glide to their new places, also from one group to another, where React builds them anew.
 * The keyboard's focus goes with its row and stays in sight.
 */
export class Slide extends Component<{ children: ReactNode }> {
  private box = createRef<HTMLDivElement>();
  private groups = new Map<string, Element | null>();

  private parts() {
    return Array.from(this.box.current?.querySelectorAll<HTMLElement>(moving) ?? []);
  }

  private inView(el: HTMLElement) {
    const page = el.closest("[data-scroll]")?.getBoundingClientRect();
    const { top, bottom } = el.getBoundingClientRect();
    return !page || (top >= page.top && bottom <= page.bottom);
  }

  // where they are seen now, also in the middle of a move
  override getSnapshotBeforeUpdate(): Before {
    const at = document.activeElement;
    const focused = at instanceof HTMLElement && at.matches(":focus-visible") && this.inView(at) ? at : undefined;
    return {
      tops: new Map(this.parts().map((el) => [idOf(el), el.getBoundingClientRect().top])),
      groups: this.groups,
      focused: focused?.dataset.id,
    };
  }

  override componentDidMount() {
    this.groups = new Map(this.parts().map((el) => [idOf(el), el.closest("section")]));
  }

  override componentDidUpdate(_p: unknown, _s: unknown, { tops, groups, focused }: Before) {
    const parts = this.parts();
    this.groups = new Map(parts.map((el) => [idOf(el), el.closest("section")]));
    const holds = focused && parts.find((el) => el.dataset.id === focused);
    if (holds) {
      if (document.activeElement === document.body) holds.focus({ preventScroll: true });
      // Enter must not open a post that went out of sight
      if (!this.inView(holds)) holds.scrollIntoView({ block: "nearest" });
    }
    const rows = parts.filter((el) => el.dataset.id);
    // another project, or back from a search: a new list, not a changed one
    if (!rows.some((el) => tops.has(idOf(el))) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const el of parts) for (const a of el.getAnimations()) if (a.id === "slide") a.cancel();
    // (all are measured before the first one moves)
    const places = parts.map((el) => [el, el.getBoundingClientRect()] as const);
    for (const [el, { top, bottom }] of places) {
      const [id, from] = [idOf(el), tops.get(idOf(el))];
      const seen = (y: number) => y > top - bottom && y < window.innerHeight;
      const how = { id: "slide", duration: 320, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" };
      if (from === undefined) {
        if (seen(top)) el.animate({ opacity: [0, 1] }, how);
        continue;
      }
      if (Math.abs(from - top) < 1 || !(seen(from) || seen(top))) continue;
      const move = el.animate({ translate: [`0 ${from - top}px`, "0 0"] }, how);
      // it passes over the others
      if (el.dataset.id && groups.get(id) !== el.closest("section")) el.dataset.lifted = "";
      if (el.dataset.lifted === undefined) continue;
      // (a move that takes this one over keeps it up)
      const down = () => {
        if (!el.getAnimations().some((a) => a.id === "slide")) delete el.dataset.lifted;
      };
      move.finished.then(down, down);
    }
  }

  override render() {
    return (
      <div data-home ref={this.box}>
        {this.props.children}
      </div>
    );
  }
}
