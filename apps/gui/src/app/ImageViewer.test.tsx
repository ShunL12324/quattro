// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actions } from "../lib/store";
import { Dialog } from "../ui/Dialog";
import { ImageViewer } from "./ImageViewer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
  }),
}));

vi.mock("../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../design/motion", () => ({
  reduced: () => true,
}));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
  // ui/Dialog opens with show() and then the top layer (showPopover, missing in happy-dom); show()
  // focuses the first focusable descendant as browsers do, so the test exercises the real bug (#890).
  vi.spyOn(HTMLDialogElement.prototype, "show").mockImplementation(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
    const first = this.querySelector<HTMLElement>("button:not(:disabled), input, textarea, [tabindex='0']");
    first?.focus();
  });
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => {
  act(() => actions.viewImages(null));
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

function render(ui: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(ui));
  return host;
}

describe("ImageViewer & Dialog initial focus (#890)", () => {
  it("opens a video with focus on the video stage, never on the open-externally button", () => {
    const open = vi.fn();
    act(() => {
      actions.viewImages(
        [
          { key: "1", src: "https://example.invalid/a.png", name: "a.png", kind: "image", open },
          { key: "2", src: "https://example.invalid/b.mp4", name: "b.mp4", kind: "video", open },
        ],
        1,
      );
    });

    const el = render(<ImageViewer />);
    const active = document.activeElement as HTMLElement | null;
    expect(active).not.toBeNull();
    expect(active?.closest("button")).toBeNull();
    expect(active?.classList.contains("viewer-stage")).toBe(true);

    // Pressing Space or Enter right after opening must never trigger the external player.
    act(() => {
      active?.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
      active?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(open).not.toHaveBeenCalled();

    // Stepping to the previous image keeps focus on the stage, not on an action button.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(el.querySelector(".viewer-stage img")).not.toBeNull();
    const afterStep = document.activeElement as HTMLElement | null;
    expect(afterStep?.closest("button")).toBeNull();
    expect(afterStep?.classList.contains("viewer-stage")).toBe(true);
  });

  it("opens an image with focus on the viewer stage, not on an action button", () => {
    const open = vi.fn();
    act(() => {
      actions.viewImages([{ key: "1", src: "https://example.invalid/a.png", name: "a.png", open }], 0);
    });

    render(<ImageViewer />);
    const active = document.activeElement as HTMLElement | null;
    expect(active?.closest("button")).toBeNull();
    expect(active?.classList.contains("viewer-stage")).toBe(true);
  });

  it("Dialog with focusField={false} leaves focus on the dialog instead of the first tool button", () => {
    const toolClick = vi.fn();
    const dialogTitle = "files";
    const toolText = "copy";
    const bodyText = "body";
    render(
      <Dialog
        title={dialogTitle}
        focusField={false}
        onClose={() => {}}
        tools={
          <button type="button" className="tool" onClick={toolClick}>
            {toolText}
          </button>
        }
      >
        <div>{bodyText}</div>
      </Dialog>,
    );

    const active = document.activeElement as HTMLElement | null;
    expect(active?.tagName).toBe("DIALOG");
    expect(active?.closest("button")).toBeNull();
    expect(toolClick).not.toHaveBeenCalled();
  });
});
