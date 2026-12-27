// @vitest-environment happy-dom
import { act, Activity, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { VideoPlayer } from "./VideoPlayer";

vi.mock("../../design", () => ({ Icon: () => null }));

beforeAll(() => initI18n("en"));

let root: Root;
let host: HTMLElement;
let loadSpy: ReturnType<typeof vi.spyOn>;
let pauseSpy: ReturnType<typeof vi.spyOn>;
let playSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("restores src and reloads when resumed from a hidden Activity tab", () => {
  const url = "/api/groups/1/file?path=demo.mp4";
  act(() =>
    root.render(
      <Activity mode="visible">
        <VideoPlayer inline src={url} name="demo.mp4" />
      </Activity>,
    ),
  );
  const video = host.querySelector<HTMLVideoElement>("video")!;
  expect(video.getAttribute("src")).toBe(url);

  // Simulate another panel tab becoming active
  act(() =>
    root.render(
      <Activity mode="hidden">
        <VideoPlayer inline src={url} name="demo.mp4" />
      </Activity>,
    ),
  );
  expect(pauseSpy).toHaveBeenCalled();
  expect(video.getAttribute("src")).toBeNull();

  loadSpy.mockClear();
  // Return to the Files tab
  act(() =>
    root.render(
      <Activity mode="visible">
        <VideoPlayer inline src={url} name="demo.mp4" />
      </Activity>,
    ),
  );
  expect(video.getAttribute("src")).toBe(url);
  expect(loadSpy).toHaveBeenCalledOnce();

  // Video can become ready and play again
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 640 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 360 });
  act(() => {
    video.dispatchEvent(new Event("loadeddata"));
  });
  act(() => video.click());
  expect(playSpy).toHaveBeenCalledOnce();
});

it("keeps src intact after StrictMode effect double-invocation", () => {
  const url = "/api/groups/1/file?path=clip.mp4";
  act(() =>
    root.render(
      <StrictMode>
        <VideoPlayer inline src={url} name="clip.mp4" />
      </StrictMode>,
    ),
  );
  const video = host.querySelector<HTMLVideoElement>("video")!;
  expect(video.getAttribute("src")).toBe(url);
  // Cleanup called load() once, and the second setup restored src and called load() again
  expect(loadSpy).toHaveBeenCalledTimes(2);
});
