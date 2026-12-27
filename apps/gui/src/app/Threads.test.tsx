// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Group } from "../lib/api";
import { ThreadList } from "./Threads";

const store = vi.hoisted((): { state: Record<string, unknown> } => ({ state: {} }));
vi.mock("../lib/store", () => ({
  useStore: (select: (s: unknown) => unknown) => select(store.state),
  useTeam: () => [],
  getState: () => store.state,
  actions: {},
}));
vi.mock("../design", () => ({ Icon: () => null }));
vi.mock("../features/runs/format", () => ({ useLastRun: () => undefined }));

const project = { id: 1, name: "app", threads: true } as Group;
const thread = (id: number, over: Partial<Group> = {}) =>
  ({ id, project: 1, name: `app ${id}`, title: `t${id}`, last_at: `2026-12-27T0${id}:00:00Z`, ...over }) as Group;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** The open rows from the top, and how many the line of the closed ones counts. */
function list(...threads: Group[]) {
  store.state = { groups: [project, ...threads], active: 1, unread: {}, drafts: {}, asks: {}, seen: {} };
  act(() => root.render(<ThreadList project={1} onFinished={() => {}} />));
  const open = [...host.querySelectorAll('[data-part="open"] .thread-row')].map((r) => r.getAttribute("data-group"));
  return `${open.join(" ")} | ${host.querySelector('[data-part="closed"] .quiet-line')?.textContent?.match(/\d+/)?.[0] ?? 0}`;
}

it("moves a thread between open and closed at once, also with the pointer over the list", () => {
  expect(list(thread(2), thread(3))).toBe("3 2 | 0");
  act(() => {
    host.querySelector(".thread-list")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  });
  // a message alone does not move a row away from under the pointer
  expect(list(thread(2, { last_at: "2026-12-27T09:00:00Z" }), thread(3))).toBe("3 2 | 0");
  expect(list(thread(2), thread(3, { closed_at: "2026-12-27T10:00:00Z" }))).toBe("2 | 1");
  expect(list(thread(2), thread(3))).toBe("3 2 | 0");
});
