import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

// @ts-expect-error ESM script without .d.ts
import noNativeTitle from "../../scripts/eslint-no-native-title.mjs";
import { tip } from "./tooltip";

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

describe("eslint rule quattro/no-native-title", () => {
  const linter = new Linter();
  const config = [
    {
      languageOptions: { ecmaVersion: 2022, parserOptions: { ecmaFeatures: { jsx: true } } },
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
    expect(lint(`<Avatar form="wheel" title="You" />`)).toHaveLength(0);
    expect(lint(`<Select title="Filter" items={[]} />`)).toHaveLength(0);
  });
});
