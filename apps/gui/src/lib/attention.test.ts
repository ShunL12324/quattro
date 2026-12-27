// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { setOverlayIcon, setBadgeCount, imageNew } = vi.hoisted(() => ({
  setOverlayIcon: vi.fn<(icon: unknown) => Promise<void>>(),
  setBadgeCount: vi.fn<(count: number | undefined) => Promise<void>>(),
  imageNew: vi.fn<(data: Uint8Array, w: number, h: number) => Promise<unknown>>(),
}));

vi.mock("./api", () => ({ inTauri: true }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onFocusChanged: vi.fn(() => Promise.resolve(() => {})),
    isFocused: vi.fn(() => Promise.resolve(true)),
    setOverlayIcon,
    setBadgeCount,
  }),
  UserAttentionType: { Informational: 1 },
}));
vi.mock("@tauri-apps/api/image", () => ({
  Image: { new: imageNew },
}));

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const fakeCtx = () =>
  ({
    fillStyle: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillText: vi.fn(),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(32 * 32 * 4) })),
  }) as unknown as CanvasRenderingContext2D;

beforeEach(() => {
  vi.resetModules();
  setOverlayIcon.mockReset().mockResolvedValue(undefined);
  setBadgeCount.mockReset().mockResolvedValue(undefined);
  imageNew.mockReset().mockResolvedValue({ kind: "icon" });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(fakeCtx());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("showWaiting on Windows", () => {
  it("drops a stale overlay whose image finishes after a newer clear", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const icon1 = deferred<{ tag: string }>();
    imageNew.mockReturnValueOnce(icon1.promise);

    const { showWaiting } = await import("./attention");
    const first = showWaiting(1);

    // Wait until overlay(1) is already inside Image.new, then clear to 0 while it is still pending.
    await vi.waitFor(() => expect(imageNew).toHaveBeenCalledTimes(1));
    const clear = showWaiting(0);
    icon1.resolve({ tag: "icon-1" });
    await Promise.all([first, clear]);

    expect(setOverlayIcon).toHaveBeenCalledTimes(1);
    expect(setOverlayIcon).toHaveBeenLastCalledWith(undefined);
  });

  it("orders overlay writes and skips superseded intermediate counts", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const firstWrite = deferred<undefined>();
    setOverlayIcon.mockReturnValueOnce(firstWrite.promise).mockResolvedValue(undefined);

    const { showWaiting } = await import("./attention");
    const p1 = showWaiting(1);
    await vi.waitFor(() => expect(setOverlayIcon).toHaveBeenCalledTimes(1));

    // While write 1 is still in flight, count moves to 2 then clears to 0.
    const p2 = showWaiting(2);
    const p3 = showWaiting(0);
    // Write 0 must not overtake write 1 while write 1 is still in flight.
    await Promise.resolve();
    expect(setOverlayIcon).toHaveBeenCalledTimes(1);

    firstWrite.resolve(undefined);
    await Promise.all([p1, p2, p3]);

    // Count 2 was skipped; final write is the clear (undefined).
    expect(imageNew).toHaveBeenCalledTimes(1);
    expect(setOverlayIcon).toHaveBeenCalledTimes(2);
    expect(setOverlayIcon).toHaveBeenLastCalledWith(undefined);
  });
});
