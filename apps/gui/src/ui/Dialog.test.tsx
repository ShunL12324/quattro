// @vitest-environment happy-dom
// ui/Dialog is not modal (#card-1080): it keeps Tab inside itself and closes light-dismiss lists.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmHost } from "./Confirm";
import { confirmAction } from "./confirmAction";
import { DialogLayer } from "./Dialog";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("../design", () => ({ Icon: () => null }));
vi.mock("../design/motion", () => ({ reduced: () => true }));

const shown = new Set<Element>();
let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
  // happy-dom has no popovers and lays nothing out: every control counts as drawn
  HTMLElement.prototype.showPopover = function () {
    shown.add(this);
  };
  HTMLElement.prototype.hidePopover = function () {
    shown.delete(this);
  };
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
    return sel === ":popover-open" ? shown.has(this) : matches.call(this, sel);
  });
  const all = document.querySelectorAll.bind(document);
  vi.spyOn(document, "querySelectorAll").mockImplementation(((sel: string) =>
    sel === "[popover]:popover-open" ? [...shown].filter((n) => n.isConnected) : all(sel)) as typeof all);
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  shown.clear();
  vi.restoreAllMocks();
});

function open(body: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <DialogLayer title="t" onClose={() => {}} focusField={false}>
        {body}
      </DialogLayer>,
    ),
  );
  return host.querySelector("dialog")!;
}

/** Presses Tab on the focused element; true when the dialog moved the focus itself. */
function tab(shift = false, taken = false) {
  const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true });
  if (taken) e.preventDefault();
  act(() => {
    document.activeElement!.dispatchEvent(e);
  });
  return e.defaultPrevented && !taken;
}

const id = () => (document.activeElement as HTMLElement).id;

describe("DialogLayer, Tab", () => {
  it("goes round past the last control and before the first, and leaves the rest to the browser", () => {
    open(
      <>
        <button type="button" id="a">
          a
        </button>
        <details>
          <summary id="s">s</summary>
        </details>
      </>,
    );
    expect(document.activeElement?.tagName).toBe("DIALOG");
    expect(tab(true)).toBe(true);
    expect(id()).toBe("s"); // a fold line is the last control
    expect(tab()).toBe(true);
    expect(id()).toBe("a");
    expect(tab()).toBe(false); // a → the fold line: the browser's own step
    (document.getElementById("s") as HTMLElement).focus();
    expect(tab(true)).toBe(false); // from the fold line back to a: not round to the end
  });

  it("does nothing with a Tab a control inside has taken", () => {
    open(
      <>
        <button type="button" id="a">
          a
        </button>
        <button type="button" id="b">
          b
        </button>
      </>,
    );
    (document.getElementById("b") as HTMLElement).focus();
    tab(false, true);
    expect(id()).toBe("b");
  });

  it("closes an open light-dismiss list as it opens, as a modal dialog did", () => {
    const list = document.createElement("div");
    list.popover = "auto";
    const pinned = document.createElement("div");
    pinned.popover = "manual";
    document.body.append(list, pinned);
    list.showPopover();
    pinned.showPopover();
    open(<button type="button">a</button>);
    expect(shown.has(list)).toBe(false);
    expect(shown.has(pinned)).toBe(true);
    list.remove();
    pinned.remove();
  });
});

describe("ConfirmHost initial focus", () => {
  it("focuses the action button on a non-destructive confirmation, never the close button", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<ConfirmHost />));

    let result: Promise<boolean>;
    act(() => {
      result = confirmAction({ title: "Restore version", action: "Restore" });
    });

    const focused = document.activeElement as HTMLButtonElement;
    expect(focused.tagName).toBe("BUTTON");
    expect(focused.textContent).toBe("Restore");
    expect(focused.classList.contains("tool")).toBe(false);

    act(() => focused.click());
    expect(await result!).toBe(true);
  });

  it("focuses Cancel on a destructive confirmation, never the close or danger button", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<ConfirmHost />));

    let result: Promise<boolean>;
    act(() => {
      result = confirmAction({ title: "Delete project", action: "Delete", danger: true });
    });

    const focused = document.activeElement as HTMLButtonElement;
    expect(focused.tagName).toBe("BUTTON");
    expect(focused.textContent).toBe("action.cancel");
    expect(focused.classList.contains("tool")).toBe(false);
    expect(host.querySelector(".danger-sign")).toBeNull();

    act(() => focused.click());
    expect(await result!).toBe(false);
  });
});
