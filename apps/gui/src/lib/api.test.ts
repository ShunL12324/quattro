// A daemon that cannot be reached (handing over to a new version, restarting) is not an operation
// error (#card-181): reads wait for it and ask again; a change is reported in the app's language.
import { afterEach, describe, expect, it, vi } from "vitest";

import { Api, ApiError, errorText, REVIVE_AFTER_MS, REVIVE_EVERY_MS, shouldRevive, unreachable } from "./api";

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("a daemon that cannot be reached", () => {
  it("is told apart from other errors", () => {
    expect(unreachable(new TypeError("Failed to fetch"))).toBe(true);
    expect(unreachable(new ApiError(null, {}, "no such group"))).toBe(false);
    expect(unreachable(new Error("boom"))).toBe(false);
  });

  it("never shows the browser's raw text", () => {
    const text = errorText(new TypeError("Failed to fetch"));
    expect(text).not.toContain("Failed to fetch");
    expect(text.length).toBeGreaterThan(0);
    // other errors keep their own text
    expect(errorText(new ApiError(null, {}, "no such group"))).toBe("no such group");
  });

  it("makes a read wait for the daemon and ask again", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(ok([{ id: 1, name: "quattro" }]));
    vi.stubGlobal("fetch", fetch);
    const groups = await new Api("http://127.0.0.1:1", "t").groups();
    expect(groups).toEqual([{ id: 1, name: "quattro" }]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("does not send a change again, and says so in the app's language", async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetch);
    const sent = new Api("http://127.0.0.1:1", "t").post(1, "hello");
    await expect(sent).rejects.toMatchObject({ code: "daemon_unreachable" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("a daemon that stays gone", () => {
  it("is started again by the shell after a while, then not more often than every few seconds", () => {
    const lost = 1_000_000;
    // connected, or just lost (a handover's new daemon is about to answer): leave it
    expect(shouldRevive(null, null, lost)).toBe(false);
    expect(shouldRevive(lost, null, lost + REVIVE_AFTER_MS - 1)).toBe(false);
    // gone for a while: start it
    expect(shouldRevive(lost, null, lost + REVIVE_AFTER_MS)).toBe(true);
    // asked just now: wait before asking again
    const asked = lost + REVIVE_AFTER_MS;
    expect(shouldRevive(lost, asked, asked + REVIVE_EVERY_MS - 1)).toBe(false);
    expect(shouldRevive(lost, asked, asked + REVIVE_EVERY_MS)).toBe(true);
  });
});
