// The keyboard in a conversation: one Tab stop for all of it, not one for each button of each message.
// It is the newest message in view; up and down go from message to message (one taller than the view
// scrolls first), Tab goes through the buttons of that message, then on to the message box.
import type { FocusEvent, KeyboardEvent, RefObject } from "react";

const MESSAGE = '[id*="-m"][tabindex="-1"], .event-group > summary, .asides > summary, .rp-talk > button';
const CONTROL = 'button, a[href], summary, input, textarea, video, audio, [tabindex="0"]';
const shown = (el: Element) => el.getClientRects().length > 0;

/** Set on the conversation's scroller; `after`: the empty stop right behind it, which lets the browser
 *  go on from there and takes in who comes back from the message box. */
export function chatKeys(scroller: RefObject<HTMLElement | null>, after: RefObject<HTMLElement | null>) {
  // the focus only passes, on its way out
  let passing = false;
  const pass = (el: HTMLElement | null) => {
    passing = true;
    el?.focus({ preventScroll: true });
    passing = false;
  };
  const messages = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>(MESSAGE)].filter(shown);
  const go = (list: HTMLElement, el: HTMLElement) => {
    // (a message reached by a quote or a search takes the focus, too, but shows no ring)
    list.dataset.keys = "";
    el.focus({ preventScroll: true });
  };
  /** Comes in at the newest message in view. */
  const enter = (list: HTMLElement) => {
    const view = list.getBoundingClientRect();
    const inView = messages(list).filter((m) => {
      const r = m.getBoundingClientRect();
      return r.bottom > view.top + 1 && r.top < view.bottom - 1;
    });
    if (inView.length) go(list, inView[inView.length - 1]);
  };

  const tabStep = (e: KeyboardEvent<HTMLElement>, list: HTMLElement, at: HTMLElement, on: HTMLElement | null) => {
    const stops = [...(on?.querySelectorAll<HTMLElement>(CONTROL) ?? [])].filter(
      (x) => x.tabIndex >= 0 && !x.matches(":disabled") && shown(x),
    );
    if (!e.shiftKey) {
      if (!stops.length || at === stops[stops.length - 1]) pass(after.current);
    } else if (at === on) {
      pass(list);
    } else if (on && at === stops[0]) {
      e.preventDefault();
      go(list, on);
    }
  };

  const arrowStep = (e: KeyboardEvent<HTMLElement>, list: HTMLElement, at: HTMLElement, on: HTMLElement) => {
    if (at.closest("input, textarea, select")) return;
    const up = e.key === "ArrowUp";
    const view = list.getBoundingClientRect();
    const box = on.getBoundingClientRect();
    // the rest of a tall message first
    if (up ? box.top < view.top - 1 : box.bottom > view.bottom + 1) return;
    const all = messages(list);
    const next = all[all.indexOf(on) + (up ? -1 : 1)];
    if (!next) return;
    e.preventDefault();
    go(list, next);
    next.scrollIntoView({ block: next.offsetHeight > list.clientHeight ? (up ? "end" : "start") : "nearest" });
  };

  return {
    onFocus(e: FocusEvent<HTMLElement>) {
      const list = e.currentTarget;
      // (a click on its empty part gives it the focus as well)
      if (!passing && e.target === list && list.matches(":focus-visible")) enter(list);
    },
    onBlur(e: FocusEvent<HTMLElement>) {
      if (!e.currentTarget.contains(e.relatedTarget)) delete e.currentTarget.dataset.keys;
    },
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      const list = e.currentTarget;
      const at = e.target as HTMLElement;
      if (!list.contains(at) || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (at.closest("[popover], [role=menu]")) return;
      const on = at.closest<HTMLElement>(MESSAGE);
      if (e.key === "Tab") {
        tabStep(e, list, at, on);
        return;
      }
      if (on && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) arrowStep(e, list, at, on);
    },
    /** The stop behind the list, reached backwards from the message box. */
    onAfterFocus() {
      if (!passing && scroller.current) enter(scroller.current);
    },
  };
}
