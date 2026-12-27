import { Linter } from "eslint";
import { describe, expect, it, vi } from "vitest";

// @ts-expect-error ESM script without .d.ts
import noNativeTitle from "../../scripts/eslint-no-native-title.mjs";
import { installTooltip, tip, tipPosition } from "./tooltip";

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

describe("tip()", () => {
  it("returns data-tip and aria-description for non-empty text", () => {
    expect(tip("Save")).toEqual({ "data-tip": "", "aria-description": "Save" });
  });

  it("includes data-tip-clipped when clipped is requested", () => {
    expect(tip("Long name", { clipped: true })).toEqual({
      "data-tip": "",
      "data-tip-clipped": "",
      "aria-description": "Long name",
    });
  });

  it("returns an empty object for empty or missing text", () => {
    expect(tip("")).toEqual({});
    expect(tip(undefined)).toEqual({});
    expect(tip(null)).toEqual({});
    expect(tip("", { clipped: true })).toEqual({});
  });
});

describe("a tip on keyboard focus", () => {
  it("shows for a focus moved by Tab, not for one given back after Esc", () => {
    vi.useFakeTimers();
    HTMLElement.prototype.showPopover ??= () => {};
    HTMLElement.prototype.hidePopover ??= () => {};
    installTooltip();
    const bubble = document.querySelector<HTMLElement>(".info-tip")!;
    const shown = vi.spyOn(bubble, "showPopover").mockImplementation(() => {});
    const button = document.createElement("button");
    button.dataset.tip = "";
    button.setAttribute("aria-description", "Actions");
    button.getClientRects = () => [rect(0, 0, 20, 20)] as unknown as DOMRectList;
    vi.spyOn(button, "matches").mockReturnValue(true);
    document.body.append(button);
    const focusAfter = (key: string) => {
      button.blur();
      document.dispatchEvent(new KeyboardEvent("keydown", { key }));
      button.focus();
      vi.runAllTimers();
    };

    focusAfter("Escape");
    expect(shown).not.toHaveBeenCalled();
    focusAfter("Tab");
    expect(shown).toHaveBeenCalledOnce();

    button.remove();
    vi.useRealTimers();
  });
});

describe("tipPosition()", () => {
  it("opens compact rail tooltips to the right of the rail, vertically centered", () => {
    const desktop = document.createElement("div");
    desktop.className = "desktop compact";
    const rail = document.createElement("aside");
    rail.className = "rail";
    rail.getBoundingClientRect = () => rect(0, 64, 60, 636);
    const search = document.createElement("button");
    search.getBoundingClientRect = () => rect(6, 64, 48, 32);
    rail.append(search);
    desktop.append(rail);

    expect(tipPosition(search, { w: 92, h: 28 }, { w: 1100, h: 700 })).toEqual({ left: 66, top: 66 });
  });

  it("clamps compact rail tooltips near the bottom edge inside the viewport", () => {
    const desktop = document.createElement("div");
    desktop.className = "desktop compact";
    const rail = document.createElement("aside");
    rail.className = "rail";
    rail.getBoundingClientRect = () => rect(0, 64, 60, 636);
    const settings = document.createElement("button");
    settings.getBoundingClientRect = () => rect(14, 668, 32, 32);
    rail.append(settings);
    desktop.append(rail);

    expect(tipPosition(settings, { w: 94, h: 28 }, { w: 1100, h: 700 })).toEqual({ left: 66, top: 664 });
  });

  it("opens compact brand rail-toggle tooltips to the right of the brand column", () => {
    const desktop = document.createElement("div");
    desktop.className = "desktop compact";
    const brand = document.createElement("div");
    brand.className = "brand";
    brand.getBoundingClientRect = () => rect(0, 0, 60, 56);
    const toggle = document.createElement("button");
    toggle.getBoundingClientRect = () => rect(14, 12, 32, 32);
    brand.append(toggle);
    desktop.append(brand);

    expect(tipPosition(toggle, { w: 125, h: 28 }, { w: 1100, h: 700 })).toEqual({ left: 66, top: 14 });
  });

  it("keeps wide rail tooltips below their trigger", () => {
    const desktop = document.createElement("div");
    desktop.className = "desktop";
    const rail = document.createElement("aside");
    rail.className = "rail";
    rail.getBoundingClientRect = () => rect(0, 64, 216, 836);
    const search = document.createElement("button");
    search.getBoundingClientRect = () => rect(10, 64, 196, 32);
    rail.append(search);
    desktop.append(rail);

    expect(tipPosition(search, { w: 92, h: 28 }, { w: 1440, h: 900 })).toEqual({ left: 62, top: 102 });
  });
});

describe("eslint rule quattro/no-native-title", () => {
  const linter = new Linter();
  const config = [
    {
      languageOptions: { ecmaVersion: 2022, parserOptions: { ecmaFeatures: { jsx: true } } },
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- untyped .mjs ESLint rule module imported without .d.ts
      plugins: { quattro: { rules: { "no-native-title": noNativeTitle } } },
      rules: { "quattro/no-native-title": "error" as const },
    },
  ];
  const lint = (code: string) => linter.verify(code, config);

  it("rejects native title= attributes on DOM elements", () => {
    expect(lint(`<button title="Close" />`)).toHaveLength(1);
    expect(lint(`<span title={fullPath}>x</span>`)).toHaveLength(1);
    expect(lint(`el.setAttribute("title", "hi");`)).toHaveLength(1);
  });

  it("allows React component title props and tip() spreads", () => {
    expect(lint(`<Dialog title="Settings"><button {...tip("Close")} /></Dialog>`)).toHaveLength(0);
    expect(lint(`<Avatar form="you" title="You" />`)).toHaveLength(0);
    expect(lint(`<Select title="Filter" items={[]} />`)).toHaveLength(0);
  });
});
