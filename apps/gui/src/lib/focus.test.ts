// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = {
  active: 1 as number | null,
  panelOpen: true,
  schedulesOpen: false,
};
const openSpy = vi.fn(async (id: number) => {
  state.active = id;
  state.schedulesOpen = false;
});

vi.mock("./store", () => ({
  getState: () => state,
  actions: {
    open: (id: number) => openSpy(id),
    loadThrough: vi.fn(async () => {}),
    fail: vi.fn(),
    togglePanel: vi.fn(),
  },
}));

import { chatMessageId, goTo, registerPageCloser } from "./focus";

/** The large window over the chat. */
let place: (() => void) | null = null;
const closePlace = () => {
  const open = place;
  place = null;
  open?.();
  return !!open;
};

function mountMessage(groupId: number, id: number) {
  const row = document.createElement("article");
  row.id = chatMessageId(groupId, id);
  row.tabIndex = -1;
  row.scrollIntoView = vi.fn();
  document.body.append(row);
  return row;
}

let unregisterPageCloser: (() => void) | null = null;

beforeEach(() => {
  state.active = 1;
  state.schedulesOpen = false;
  openSpy.mockClear();
  unregisterPageCloser = registerPageCloser(closePlace);
  window.matchMedia = vi.fn().mockReturnValue({ matches: false });
  document.body.innerHTML = '<div class="desktop"></div>';
});

afterEach(() => {
  unregisterPageCloser?.();
  unregisterPageCloser = null;
  place = null;
  document.body.innerHTML = "";
});

it("goTo closes the large window and reveals the message when the target chat is already active", async () => {
  const closed = vi.fn();
  place = closed;
  const row = mountMessage(1, 42);

  await goTo(1, 42);

  expect(closed).toHaveBeenCalledOnce();
  expect(openSpy).not.toHaveBeenCalled();
  expect(row.scrollIntoView).toHaveBeenCalled();
  expect(document.activeElement).toBe(row);
  expect(row.classList.contains("flash")).toBe(true);
});

it("goTo closes the large window before switching to a different chat", async () => {
  const order: string[] = [];
  place = () => order.push("close");
  openSpy.mockImplementationOnce(async (id: number) => {
    order.push(`open:${id}`);
    state.active = id;
    mountMessage(id, 99);
  });

  await goTo(2, 99);

  expect(order).toEqual(["close", "open:2"]);
  const row = document.getElementById(chatMessageId(2, 99))!;
  expect(row.scrollIntoView).toHaveBeenCalled();
  expect(document.activeElement).toBe(row);
  expect(row.classList.contains("flash")).toBe(true);
});

it("goTo leaves Schedules for the chat that was open before, and shows the message once it is drawn", async () => {
  state.schedulesOpen = true;
  const drawn: HTMLElement[] = [];
  openSpy.mockImplementationOnce(async () => {
    state.schedulesOpen = false;
    // the chat is drawn anew, after the store has changed
    requestAnimationFrame(() => drawn.push(mountMessage(1, 42)));
  });

  expect(await goTo(1, 42)).toBe(true);

  expect(openSpy).toHaveBeenCalledWith(1);
  expect(drawn[0].scrollIntoView).toHaveBeenCalled();
  expect(document.activeElement).toBe(drawn[0]);
});
