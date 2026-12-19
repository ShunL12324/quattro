// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { contextAction } from "./contextMenu";
import { NativeMenuGuard } from "./nativeMenu";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("./Actions", () => ({
  ContextMenu: ({ items }: { items: { id: string }[] }) => <div data-menu={items.map((i) => i.id).join(",")} />,
}));
vi.mock("../lib/store", () => ({ actions: { fail: vi.fn() } }));

const el = (html: string) => {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host.firstElementChild!;
};

describe("contextAction", () => {
  it("leaves a right-click a Quattro menu took alone", () => {
    expect(contextAction(el("<div></div>"), true, "")).toBe("taken");
  });
  it("lets text fields keep the native menu", () => {
    expect(contextAction(el("<input type='text'>"), false, "")).toBe("native");
    expect(contextAction(el("<textarea></textarea>"), false, "x")).toBe("native");
    expect(contextAction(el("<div contenteditable='true'><b>x</b></div>").firstElementChild, false, "")).toBe("native");
  });
  it("does not treat checkboxes or buttons as text fields", () => {
    expect(contextAction(el("<input type='checkbox'>"), false, "")).toBe("none");
    expect(contextAction(el("<div contenteditable='false'></div>"), false, "")).toBe("none");
  });
  it("offers copy on selected text and nothing elsewhere", () => {
    expect(contextAction(el("<p>hello</p>"), false, "hello")).toBe("copy");
    expect(contextAction(el("<p>hello</p>"), false, "  ")).toBe("none");
  });
});

describe("NativeMenuGuard", () => {
  let root: ReturnType<typeof createRoot> | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = "";
  });
  const mount = () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<NativeMenuGuard />));
  };
  const rightClick = (target: Element, prevent = false) => {
    const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 });
    if (prevent) target.addEventListener("contextmenu", (ev) => ev.preventDefault(), { once: true });
    act(() => void target.dispatchEvent(e));
    return e;
  };

  it("suppresses the page menu on a blank area", () => {
    mount();
    expect(rightClick(el("<div>blank</div>")).defaultPrevented).toBe(true);
    expect(document.querySelector("[data-menu]")).toBeNull();
  });
  it("keeps the native menu in a text field", () => {
    mount();
    expect(rightClick(el("<textarea></textarea>")).defaultPrevented).toBe(false);
  });
  it("opens the copy menu on a selection", () => {
    mount();
    const p = el("<p>selected words</p>");
    vi.spyOn(window, "getSelection").mockReturnValue({ toString: () => "selected words" } as Selection);
    expect(rightClick(p).defaultPrevented).toBe(true);
    expect(document.querySelector("[data-menu]")?.getAttribute("data-menu")).toBe("copy");
    vi.restoreAllMocks();
  });
  it("ignores a right-click another menu already took", () => {
    mount();
    rightClick(el("<div>row</div>"), true);
    expect(document.querySelector("[data-menu]")).toBeNull();
  });
});
