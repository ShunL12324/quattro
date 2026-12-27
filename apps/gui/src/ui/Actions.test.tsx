// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Actions, ContextMenu } from "./Actions";
import { isContextMenuKey } from "./contextMenu";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock("../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
const openPopovers = new WeakSet<Element>();
const hideSpy = vi.fn();

beforeEach(() => {
  hideSpy.mockReset();
  const proto = HTMLElement.prototype as HTMLElement & {
    showPopover: () => void;
    hidePopover: () => void;
  };
  proto.showPopover = function () {
    openPopovers.add(this);
  };
  proto.hidePopover = function () {
    hideSpy(this);
    openPopovers.delete(this);
  };
  const origMatches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
    if (sel === ":popover-open") return openPopovers.has(this);
    return origMatches.call(this, sel);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function render(ui: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(ui));
  return host;
}

describe("Actions trigger tooltips", () => {
  it("uses Quattro tip() attributes instead of native title on all trigger variants", () => {
    const items = [{ id: "copy", label: "Copy" }];
    for (const props of [
      { label: "More actions", items },
      { label: "More compact", items, compact: true },
      { label: "More bar", items, bar: true },
    ]) {
      const el = render(<Actions {...props} />);
      const trigger = el.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!;
      expect(trigger.hasAttribute("title")).toBe(false);
      expect(trigger.hasAttribute("data-tip")).toBe(true);
      expect(trigger.getAttribute("aria-description")).toBe(props.label);
      expect(trigger.getAttribute("aria-label")).toBe(props.label);
      act(() => root!.unmount());
      root = null;
      host?.remove();
      host = null;
    }
  });
});

describe("Actions cascading submenu", () => {
  it("opens submenu with ArrowRight, survives fresh items on rerender, closes only submenu with Escape, and selects child", () => {
    const picked: string[] = [];
    const makeItems = () => [
      { id: "copy", label: "Copy", icon: "copy", key: "C", onSelect: () => picked.push("copy") },
      {
        id: "assign",
        label: "Reassign",
        icon: "person",
        children: [
          { id: "mira", label: "Mira", selected: true, onSelect: () => picked.push("mira") },
          { id: "iris", label: "Iris", onSelect: () => picked.push("iris") },
        ],
      },
    ];
    const el = render(<Actions label="Task actions" items={makeItems()} />);

    const trigger = el.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!;
    act(() => trigger.click());

    const menus = () => [...el.querySelectorAll<HTMLElement>("[role=menu]")];
    expect(menus()).toHaveLength(1);

    // Move down to "Reassign" and open submenu with ArrowRight.
    act(() => {
      menus()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement?.getAttribute("data-action-id")).toBe("assign");

    act(() => {
      menus()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(menus()).toHaveLength(2);
    expect(document.activeElement?.getAttribute("data-action-id")).toBe("mira");

    // Parent rerender with newly allocated items array must NOT hide the open submenu or drop focus.
    hideSpy.mockClear();
    act(() => root!.render(<Actions label="Task actions" items={makeItems()} />));
    expect(hideSpy).not.toHaveBeenCalled();
    expect(menus()).toHaveLength(2);
    expect(document.activeElement?.getAttribute("data-action-id")).toBe("mira");

    // Escape closes ONLY the submenu and returns focus to the parent item.
    act(() => {
      menus()[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(menus()).toHaveLength(1);
    expect(document.activeElement?.getAttribute("data-action-id")).toBe("assign");

    // Open again, click Iris to select and close both menus.
    act(() => {
      menus()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(menus()).toHaveLength(2);
    const irisBtn = menus()[1].querySelector<HTMLButtonElement>('[data-action-id="iris"]')!;
    act(() => irisBtn.click());

    expect(picked).toEqual(["iris"]);
    expect(menus()).toHaveLength(0);
  });

  it("ContextMenu anchors at a point, supports Escape/blur refocus contract, and detects Shift+F10 and ContextMenu keys", () => {
    const onClose = vi.fn();
    const picked: string[] = [];
    const el = render(
      <ContextMenu
        label="Row menu"
        pos={{ x: 120, y: 80 }}
        items={[{ id: "copy", label: "Copy", icon: "copy", key: "C", onSelect: () => picked.push("copy") }]}
        onClose={onClose}
      />,
    );

    const menu = el.querySelector<HTMLElement>("[role=menu]")!;
    expect(menu).toBeTruthy();
    expect(menu.style.left).toBe("120px");
    expect(menu.style.top).toBe("80px");

    act(() => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledWith(true);

    onClose.mockClear();
    act(() => {
      menu.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
    });
    expect(onClose).toHaveBeenCalledWith(false);

    expect(
      isContextMenuKey({
        key: "F10",
        shiftKey: true,
        nativeEvent: { isComposing: false },
      } as unknown as React.KeyboardEvent),
    ).toBe(true);
    expect(
      isContextMenuKey({
        key: "ContextMenu",
        shiftKey: false,
        nativeEvent: { isComposing: false },
      } as unknown as React.KeyboardEvent),
    ).toBe(true);
    expect(
      isContextMenuKey({
        key: "F10",
        shiftKey: false,
        nativeEvent: { isComposing: false },
      } as unknown as React.KeyboardEvent),
    ).toBe(false);
  });
});
