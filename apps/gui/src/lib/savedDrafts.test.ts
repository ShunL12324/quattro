// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_DRAFTS_KEY, DECISION_DRAFTS_KEY, SAVE_INTERVAL_MS } from "./savedDrafts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mountHook<T>(useValue: () => T): { current: () => T; unmount: () => void } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let latest!: T;
  function Probe() {
    latest = useValue();
    return null;
  }
  act(() => {
    root.render(createElement(Probe));
  });
  return {
    current: () => latest,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

describe("savedDrafts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
  });

  it("gathers rapid chat draft writes to at most one every 500 ms", async () => {
    const mod = await import("./savedDrafts");
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    mod.loadSavedChatDrafts();
    mod.saveChatDrafts({ 1: { text: "h" } });
    mod.saveChatDrafts({ 1: { text: "he" } });
    mod.saveChatDrafts({ 1: { text: "hel" } });
    mod.saveChatDrafts({ 1: { text: "hello" } });

    expect(setItem).not.toHaveBeenCalled();

    vi.advanceTimersByTime(SAVE_INTERVAL_MS - 1);
    expect(setItem).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(CHAT_DRAFTS_KEY) ?? "{}")).toEqual({ "1": "hello" });

    // Unchanged text (e.g. only attachment upload progress changed) writes nothing.
    mod.saveChatDrafts({ 1: { text: "hello" } });
    vi.advanceTimersByTime(SAVE_INTERVAL_MS * 2);
    expect(setItem).toHaveBeenCalledTimes(1);

    // Continuous typing across two intervals writes once per interval.
    mod.saveChatDrafts({ 1: { text: "hello w" } });
    vi.advanceTimersByTime(200);
    mod.saveChatDrafts({ 1: { text: "hello wo" } });
    vi.advanceTimersByTime(300);
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(JSON.parse(localStorage.getItem(CHAT_DRAFTS_KEY) ?? "{}")).toEqual({ "1": "hello wo" });
  });

  it("flushes pending chat and decision drafts at once on pagehide", async () => {
    const mod = await import("./savedDrafts");
    mod.loadSavedChatDrafts();
    mod.loadSavedDecisionDrafts();

    mod.saveChatDrafts({ 2: { text: "before reload" }, [-1000001]: { text: "remote draft" } });
    mod.saveDecisionDrafts(new Map([["2:42", { picked: "A", text: "because" }]]));

    expect(localStorage.getItem(CHAT_DRAFTS_KEY)).toBeNull();
    expect(localStorage.getItem(DECISION_DRAFTS_KEY)).toBeNull();

    window.dispatchEvent(new Event("pagehide"));

    expect(JSON.parse(localStorage.getItem(CHAT_DRAFTS_KEY) ?? "{}")).toEqual({
      "2": "before reload",
      "-1000001": "remote draft",
    });
    expect(JSON.parse(localStorage.getItem(DECISION_DRAFTS_KEY) ?? "{}")).toEqual({
      "2:42": { picked: "A", text: "because" },
    });
  });

  it("drops empty texts, unstarted fractional thread ids, and corrupt entries", async () => {
    localStorage.setItem(CHAT_DRAFTS_KEY, "{not-json");
    localStorage.setItem(
      DECISION_DRAFTS_KEY,
      JSON.stringify({ bad: { picked: "A", text: "" }, "1:2": { picked: "B", text: "hi" } }),
    );
    const mod = await import("./savedDrafts");

    expect(mod.loadSavedChatDrafts()).toEqual({});
    expect(Object.fromEntries(mod.loadSavedDecisionDrafts())).toEqual({
      "1:2": { picked: "B", text: "hi" },
    });

    mod.saveChatDrafts({
      1: { text: "" },
      1.5: { text: "unstarted thread" },
      3: { text: "real thread" },
    });
    vi.advanceTimersByTime(SAVE_INTERVAL_MS);
    expect(JSON.parse(localStorage.getItem(CHAT_DRAFTS_KEY) ?? "{}")).toEqual({ "3": "real thread" });

    mod.saveChatDrafts({ 3: { text: "" } });
    vi.advanceTimersByTime(SAVE_INTERVAL_MS);
    expect(localStorage.getItem(CHAT_DRAFTS_KEY)).toBeNull();
  });

  it("restores unsent chat text across a restart and clears it when sent or removed", async () => {
    const composer1 = await import("./store/composer");
    const events1 = await import("./store/events");

    composer1.updateDraft(10, { text: "keep me" });
    composer1.updateDraft(11, { text: "delete me" });
    vi.advanceTimersByTime(SAVE_INTERVAL_MS);

    events1.applyEvent({ kind: "group_removed", group_id: 11 });
    vi.advanceTimersByTime(SAVE_INTERVAL_MS);

    // Simulate an app restart by reloading the store modules fresh.
    vi.resetModules();
    const state2 = await import("./store/state");
    expect(state2.getState().drafts[10]?.text).toBe("keep me");
    expect(state2.getState().drafts[11]).toBeUndefined();

    // Clearing the text removes it from storage so it does not come back.
    const composer2 = await import("./store/composer");
    composer2.updateDraft(10, { text: "" });
    window.dispatchEvent(new Event("pagehide"));

    vi.resetModules();
    const state3 = await import("./store/state");
    expect(state3.getState().drafts[10]).toBeUndefined();
  });

  it("clears saved chat text when sent and restores it if sending fails", async () => {
    const composer1 = await import("./store/composer");
    const state1 = await import("./store/state");

    const post = vi.fn().mockResolvedValue({
      id: 99,
      group_id: 20,
      sender: "boss",
      kind: "chat",
      text: "ship it",
      mentions: [],
      reply_to: null,
      attachments: [],
      created_at: new Date().toISOString(),
    });
    state1.set({ api: { post } as unknown as NonNullable<ReturnType<typeof state1.getState>["api"]> });

    composer1.updateDraft(20, { text: "ship it" });
    vi.advanceTimersByTime(SAVE_INTERVAL_MS);
    expect(JSON.parse(localStorage.getItem(CHAT_DRAFTS_KEY) ?? "{}")).toEqual({ "20": "ship it" });

    await composer1.send(20, "ship it", []);
    vi.advanceTimersByTime(SAVE_INTERVAL_MS);
    expect(localStorage.getItem(CHAT_DRAFTS_KEY)).toBeNull();

    // After restart, the sent text does not come back.
    vi.resetModules();
    const state2 = await import("./store/state");
    expect(state2.getState().drafts[20]).toBeUndefined();

    // If sending fails, the text returns to the draft and is persisted again.
    const composer2 = await import("./store/composer");
    const failingPost = vi.fn().mockRejectedValue(new Error("offline"));
    state2.set({ api: { post: failingPost } as unknown as NonNullable<ReturnType<typeof state2.getState>["api"]> });
    composer2.updateDraft(20, { text: "retry me" });
    await expect(composer2.send(20, "retry me", [])).rejects.toThrow("offline");
    vi.advanceTimersByTime(SAVE_INTERVAL_MS);
    expect(JSON.parse(localStorage.getItem(CHAT_DRAFTS_KEY) ?? "{}")).toEqual({ "20": "retry me" });
  });

  it("restores half-written decision answers across a restart and clears answered or pruned ones", async () => {
    const dec1 = await import("./decisionDrafts");
    const h1 = mountHook(() => dec1.useDecisionDraft(5, 100));
    const h2 = mountHook(() => dec1.useDecisionDraft(5, 101));
    const h3 = mountHook(() => dec1.useDecisionDraft(6, 200));

    act(() => {
      h1.current()[1]({ picked: "A", text: "yes please" });
      h2.current()[1]({ picked: null, text: "other idea" });
      h3.current()[1]({ picked: "B", text: "" });
    });
    vi.advanceTimersByTime(SAVE_INTERVAL_MS);
    h1.unmount();
    h2.unmount();
    h3.unmount();

    // Simulate restart.
    vi.resetModules();
    const dec2 = await import("./decisionDrafts");
    const r1 = mountHook(() => dec2.useDecisionDraft(5, 100));
    const r2 = mountHook(() => dec2.useDecisionDraft(5, 101));
    const r3 = mountHook(() => dec2.useDecisionDraft(6, 200));
    expect(r1.current()[0]).toEqual({ picked: "A", text: "yes please" });
    expect(r2.current()[0]).toEqual({ picked: null, text: "other idea" });
    expect(r3.current()[0]).toEqual({ picked: "B", text: "" });

    // Answer 5:100 and prune group 5 leaving only 101 open; group 6 stays untouched.
    act(() => {
      dec2.clearDecisionDraft(5, 100);
      dec2.pruneDecisionDrafts(5, [101]);
    });
    window.dispatchEvent(new Event("pagehide"));
    r1.unmount();
    r2.unmount();
    r3.unmount();

    vi.resetModules();
    const dec3 = await import("./decisionDrafts");
    const c1 = mountHook(() => dec3.useDecisionDraft(5, 100));
    const c2 = mountHook(() => dec3.useDecisionDraft(5, 101));
    const c3 = mountHook(() => dec3.useDecisionDraft(6, 200));
    expect(c1.current()[0]).toEqual({ picked: null, text: "" });
    expect(c2.current()[0]).toEqual({ picked: null, text: "other idea" });
    expect(c3.current()[0]).toEqual({ picked: "B", text: "" });
    c1.unmount();
    c2.unmount();
    c3.unmount();
  });
});
