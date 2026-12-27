// A click on "update" installs the newest release there is at that moment (#card-1130). The updater
// plugin is a stand-in here: nothing is downloaded or installed.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type * as Updater from "./updater";

const check = vi.fn();
vi.mock("@tauri-apps/plugin-updater", () => ({ check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn(async () => {}) }));
vi.mock("./api", () => ({ inTauri: true }));

const release = (version: string) => ({
  version,
  download: vi.fn(async () => {}),
  install: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
});
const never = () => new Promise<never>(() => {});

let updater: typeof Updater;
const old = () => release("0.1.83");

/** The app has found `update` and shows it. */
async function shown(update: ReturnType<typeof release>) {
  check.mockResolvedValueOnce(update);
  await updater.checkForUpdate(true);
  expect(updater.updateState()).toEqual({ kind: "ready", update });
}

beforeEach(async () => {
  vi.stubEnv("DEV", false);
  vi.useFakeTimers();
  vi.resetModules();
  check.mockReset();
  updater = await import("./updater");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("installs a newer release that came out after the last check", async () => {
  const known = old();
  const newer = release("0.1.84");
  await shown(known);
  check.mockResolvedValueOnce(newer);
  await updater.installUpdate();
  expect(newer.install).toHaveBeenCalledOnce();
  expect(known.download).not.toHaveBeenCalled();
  expect(updater.updateState().kind).toBe("restarting");
});

it("installs the known one when the new check fails", async () => {
  const known = old();
  await shown(known);
  check.mockRejectedValueOnce(new Error("offline"));
  await updater.installUpdate();
  expect(known.install).toHaveBeenCalledOnce();
});

it("installs the known one when the new check hangs, and shows at once that it works", async () => {
  const known = old();
  await shown(known);
  check.mockImplementationOnce(never);
  const done = updater.installUpdate();
  expect(updater.updateState()).toEqual({ kind: "downloading", percent: null });
  await vi.advanceTimersByTimeAsync(updater.LOOK_AGAIN_MS - 1);
  expect(known.download).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await done;
  expect(known.install).toHaveBeenCalledOnce();
});

it("installs nothing when the release was taken back", async () => {
  const known = old();
  await shown(known);
  check.mockResolvedValueOnce(null);
  await updater.installUpdate();
  expect(known.download).not.toHaveBeenCalled();
  expect(updater.updateState().kind).toBe("latest");
});

it("downloads once on a double click", async () => {
  const known = old();
  const newer = release("0.1.84");
  await shown(known);
  check.mockResolvedValue(newer);
  await Promise.all([updater.installUpdate(), updater.installUpdate()]);
  expect(newer.download).toHaveBeenCalledOnce();
  expect(known.download).not.toHaveBeenCalled();
});

it("offers the update again after a failed download", async () => {
  const known = old();
  await shown(known);
  known.download.mockRejectedValueOnce(new Error("cut off"));
  check.mockResolvedValue(known);
  await updater.installUpdate();
  expect(updater.updateState()).toEqual({ kind: "failed", error: "cut off", update: known });
  await updater.installUpdate();
  expect(known.install).toHaveBeenCalledOnce();
});

it("keeps a shown update in place during a quiet check, also when that fails", async () => {
  const known = old();
  await shown(known);
  let fail = (_: Error) => {};
  check.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  const quiet = updater.checkForUpdate(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(updater.updateState()).toEqual({ kind: "ready", update: known });
  fail(new Error("offline"));
  await quiet;
  expect(updater.updateState()).toEqual({ kind: "ready", update: known });
});

it("lets a click win over a quiet check that answers later", async () => {
  const known = old();
  await shown(known);
  let answer = (_: unknown) => {};
  check.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const quiet = updater.checkForUpdate(true);
  await vi.advanceTimersByTimeAsync(0);
  check.mockResolvedValueOnce(known);
  await updater.installUpdate();
  answer(release("0.1.84"));
  await quiet;
  expect(updater.updateState().kind).toBe("restarting");
});

it("looks by itself every hour", async () => {
  check.mockResolvedValue(null);
  updater.startUpdater();
  await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(check).toHaveBeenCalledTimes(2);
});
