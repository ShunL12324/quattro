// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = { active: 1 as number | null, taskDetail: null as number | null, panelOpen: true, schedulesOpen: false };
const openSpy = vi.fn(async (id: number) => {
  state.active = id;
  state.taskDetail = null;
  state.schedulesOpen = false;
});
const closeTaskSpy = vi.fn(() => {
  state.taskDetail = null;
});

vi.mock("./store", () => ({
  getState: () => state,
  actions: {
    open: (id: number) => openSpy(id),
    closeTask: () => closeTaskSpy(),
    loadThrough: vi.fn(async () => {}),
    fail: vi.fn(),
    togglePanel: vi.fn(),
  },
}));

import { closePages, openPage } from "../features/panel/pages";
import { chatMessageId, goTo, jumpToMessage, registerPageCloser } from "./focus";

const cleanups: (() => void)[] = [];

function mountPage(label: string, onClose: () => void) {
  const el = document.createElement("section");
  el.className = "detail-page";
  el.dataset.page = "detail";
  el.setAttribute("aria-label", label);
  document.body.append(el);
  const take = openPage({
    el,
    close: () => {
      onClose();
      take();
      el.remove();
    },
  });
  cleanups.push(() => {
    if (el.isConnected) {
      take();
      el.remove();
    }
  });
  return el;
}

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
  state.taskDetail = null;
  state.schedulesOpen = false;
  openSpy.mockClear();
  closeTaskSpy.mockClear();
  unregisterPageCloser = registerPageCloser(closePages);
  window.matchMedia = vi.fn().mockReturnValue({ matches: false });
  document.body.innerHTML = '<div class="desktop"></div>';
});

afterEach(() => {
  unregisterPageCloser?.();
  unregisterPageCloser = null;
  while (cleanups.length) cleanups.pop()?.();
  document.body.innerHTML = "";
});

it("goTo closes open detail pages and reveals the message when the target chat is already active", async () => {
  const closed: string[] = [];
  state.taskDetail = 12;
  mountPage("file", () => closed.push("file"));
  mountPage("task", () => {
    closed.push("task");
    state.taskDetail = null;
  });
  const row = mountMessage(1, 42);

  await goTo(1, 42);

  expect(closed).toEqual(["task", "file"]);
  expect(openSpy).not.toHaveBeenCalled();
  expect(row.scrollIntoView).toHaveBeenCalled();
  expect(document.activeElement).toBe(row);
  expect(row.classList.contains("flash")).toBe(true);
  expect(document.querySelector<HTMLElement>(".desktop")!.dataset.page).toBeUndefined();
});

it("goTo closes open detail pages before switching to a different chat", async () => {
  const order: string[] = [];
  mountPage("file", () => order.push("close:file"));
  openSpy.mockImplementationOnce(async (id: number) => {
    order.push(`open:${id}`);
    state.active = id;
    mountMessage(id, 99);
  });

  await goTo(2, 99);

  expect(order).toEqual(["close:file", "open:2"]);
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

it("jumpToMessage closes an open task even when its close handler leaves taskDetail set", async () => {
  const closed: string[] = [];
  state.taskDetail = 7;
  // Simulates TaskDetail in unmodified edit mode where onClose only exits editing.
  mountPage("task", () => closed.push("stopEdit"));
  const row = mountMessage(1, 15);

  await jumpToMessage(1, 15);

  expect(closed).toEqual(["stopEdit"]);
  expect(closeTaskSpy).toHaveBeenCalledTimes(1);
  expect(state.taskDetail).toBeNull();
  expect(row.scrollIntoView).toHaveBeenCalled();
  expect(document.activeElement).toBe(row);
  expect(row.classList.contains("flash")).toBe(true);
});
