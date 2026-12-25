// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Message } from "../../lib/api";
import { Where } from "./Moved";

const { moveMessage, stayHere, state } = vi.hoisted(() => {
  const moveMessage = vi.fn(() => Promise.resolve());
  const stayHere = vi.fn(() => Promise.resolve());
  const thread = (id: number, title: string, closed_at: string | null = null) => ({ id, project: 1, title, closed_at });
  const groups = [thread(2, "Search"), thread(3, "Checkout"), thread(4, "Prices", "2026-12-25T10:00:00Z")];
  return { moveMessage, stayHere, state: { api: { moveMessage, stayHere }, groups } };
});
vi.mock("../../lib/store", () => ({
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  getState: () => state,
  actions: { fail: vi.fn() },
}));

const message = { id: 9, sender: "boss", meta: { where: { threads: [3, 2, 4], title: "Photos" } } } as Message;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<Where m={message} groupId={1} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const buttons = () => [...host.querySelectorAll("button")];
const click = (n: number) => act(async () => buttons()[n].click());

it("offers the open threads in the front desk's order, then a new one and staying here", () => {
  expect(buttons()).toHaveLength(4);
  expect(
    buttons()
      .slice(0, 2)
      .map((b) => b.textContent),
  ).toEqual(["Checkout", "Search"]);
});

it("each answer goes to the daemon", async () => {
  await click(0);
  expect(moveMessage).toHaveBeenLastCalledWith(1, 9, { thread: 3 });
  await click(2);
  expect(moveMessage).toHaveBeenLastCalledWith(1, 9, {});
  await click(3);
  expect(stayHere).toHaveBeenCalledWith(1, 9);
});
