import { describe, expect, it } from "vitest";

import { captureAnchor, restoreAnchor } from "./scrollAnchor";

// happy-dom has no layout. Model variable-height rows in a bottom-aligned scrollport.
function conversation() {
  const history = document.createElement("div");
  const stream = document.createElement("div");
  stream.className = "stream";
  history.append(stream);
  const heights = new Map<Element, number>();
  let top = 80;
  history.getBoundingClientRect = () => new DOMRect(0, top, 300, 200);
  function row(id: string, height: number) {
    const el = document.createElement("article");
    el.id = id;
    heights.set(el, height);
    el.getBoundingClientRect = () => {
      const rows = Array.from(stream.children);
      const below = rows.slice(rows.indexOf(el)).reduce((sum, r) => sum + heights.get(r)!, 0);
      return new DOMRect(0, top + 200 - below - history.scrollTop, 300, height);
    };
    return el;
  }
  const reading = row("reading", 180);
  stream.append(row("old", 100), reading, row("latest", 280));
  history.scrollTop = -160;
  return { history, stream, reading, row, moveViewport: () => (top += 50) };
}

describe("chat reading position", () => {
  it("keeps the same line when older rows are prepended", () => {
    const { history, stream, reading, row } = conversation();
    const anchor = captureAnchor(history);
    expect(anchor).toEqual({ row: reading, offset: -100 });
    stream.prepend(row("older", 450));
    history.scrollTop -= 450;
    restoreAnchor(history, anchor);
    expect(captureAnchor(history)).toEqual(anchor);
  });

  it("restores the visible message after a hidden group receives new rows", () => {
    const { history, stream, row, moveViewport } = conversation();
    const anchor = captureAnchor(history);
    stream.append(row("new", 320), row("newer", 120));
    moveViewport();
    history.scrollTop = -800;
    restoreAnchor(history, anchor);
    expect(history.scrollTop).toBe(-600);
    expect(captureAnchor(history)).toEqual(anchor);
  });

  it("follows the newest message from the bottom or when the saved row is gone", () => {
    const { history, stream, reading, row } = conversation();
    const lost = captureAnchor(history);
    history.scrollTop = 0;
    const bottom = captureAnchor(history);
    expect(bottom).toBeNull();
    stream.append(row("new", 100));
    reading.remove();
    for (const anchor of [bottom, lost]) {
      history.scrollTop = -200;
      restoreAnchor(history, anchor);
      expect(history.scrollTop).toBe(0);
    }
  });
});
