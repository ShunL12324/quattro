// A daemon that cannot be reached (handing over to a new version, restarting) is not an operation
// error (#card-181): reads wait for it and ask again; a change is reported in the app's language.
import { afterEach, describe, expect, it, vi } from "vitest";

import { Api, ApiError, errorText, unreachable } from "./api";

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
