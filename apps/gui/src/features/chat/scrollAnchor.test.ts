import { describe, expect, it } from "vitest";

import { atEnd, captureAnchor, restoreAnchor } from "./scrollAnchor";

// happy-dom has no layout. Model variable-height rows in a 200 px scrollport that scrolls either from
// the newest message (reverse, offsets up to 0) or from the top (where the browser has scroll anchoring).
function conversation(reverse: boolean) {
  const history = document.createElement("div");
  history.style.flexDirection = reverse ? "column-reverse" : "column";
  const stream = document.createElement("div");
  stream.className = "stream";
  history.append(stream);
  document.body.replaceChildren(history);
  const heights = new Map<Element, number>();
  let top = 80;
  const total = () => Array.from(stream.children).reduce((sum, r) => sum + (heights.get(r) ?? 0), 0);
  history.getBoundingClientRect = () => new DOMRect(0, top, 300, 200);
  Object.defineProperty(history, "clientHeight", { get: () => 200 });
  Object.defineProperty(history, "scrollHeight", { get: () => total() });
  function row(id: string, height: number, tag = "article") {
    const el = document.createElement(tag);
    el.id = id;
    heights.set(el, height);
    el.getBoundingClientRect = () => {
      const rows = Array.from(stream.children);
      const above = rows.slice(0, rows.indexOf(el)).reduce((sum, r) => sum + heights.get(r)!, 0);
      const y = reverse ? top + 200 - (total() - above) - history.scrollTop : top + above - history.scrollTop;
      return new DOMRect(0, y, 300, height);
    };
    return el;
  }
  const reading = row("reading", 180);
  stream.append(row("old", 100), reading, row("latest", 280));
  // 'reading' starts 100 px above the view's top
  history.scrollTop = reverse ? -160 : 200;
  return { history, stream, reading, row, moveViewport: () => (top += 50) };
}

describe.each([
  ["reverse", true],
  ["from the top", false],
])("chat reading position (%s)", (_, reverse) => {
  it("keeps the same line when older rows are prepended", () => {
    const { history, stream, row } = conversation(reverse);
    const anchor = captureAnchor(history);
    expect(anchor).toEqual({ id: "reading", offset: -100 });
    stream.prepend(row("older", 450));
    history.scrollTop -= 450;
    restoreAnchor(history, anchor);
    expect(captureAnchor(history)).toEqual(anchor);
  });

  it("restores the visible message after a hidden group receives new rows", () => {
    const { history, stream, row, moveViewport } = conversation(reverse);
    const anchor = captureAnchor(history);
    stream.append(row("new", 320), row("newer", 120));
    moveViewport();
    history.scrollTop = reverse ? -800 : 0;
    restoreAnchor(history, anchor);
    expect(captureAnchor(history)).toEqual(anchor);
  });

  it("follows the newest message from the end or when the saved row is gone", () => {
    const { history, stream, reading, row } = conversation(reverse);
    const lost = captureAnchor(history);
    history.scrollTop = reverse ? 0 : history.scrollHeight - 200;
    const end = captureAnchor(history);
    expect(end).toBeNull();
    stream.append(row("new", 100));
    reading.remove();
    for (const anchor of [end, lost]) {
      history.scrollTop = reverse ? -200 : 0;
      restoreAnchor(history, anchor);
      expect(atEnd(history)).toBe(true);
    }
  });

  it("keeps a line that folds into a group of events at that group's line", () => {
    const { history, reading, row } = conversation(reverse);
    const anchor = captureAnchor(history);
    // React mounts the folded line anew inside the group (another element with the same id)
    const group = row("reading-events", 180, "details");
    group.append(row("reading", 0, "div"));
    reading.replaceWith(group);
    history.scrollTop += 300;
    restoreAnchor(history, anchor);
    expect(captureAnchor(history)).toEqual({ id: "reading-events", offset: -100 });
  });
});
