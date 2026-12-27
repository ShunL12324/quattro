import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";

import noNativeTitle from "./eslint-no-native-title.mjs";

const linter = new Linter({ configType: "flat" });
const config = [
  {
    files: ["**/*.tsx"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { quattro: { rules: { "no-native-title": noNativeTitle } } },
    rules: { "quattro/no-native-title": "error" },
  },
];

const lint = (code) => linter.verify(code, config, { filename: "test.tsx" });

describe("quattro/no-native-title", () => {
  it("reports direct title attributes and spread props objects with title on DOM elements", () => {
    expect(lint(`export const A = () => <button title="Hi" />;`)).toHaveLength(1);
    expect(lint(`export const A = () => <button {...{ title: "Hi" }} />;`)).toHaveLength(1);
    expect(
      lint(`
        export function A({ label }: { label: string }) {
          const triggerProps = { type: "button" as const, title: label };
          return <button {...triggerProps} />;
        }
      `),
    ).toHaveLength(1);
    expect(
      lint(`
        export function A({ label }: { label: string }) {
          const base = { title: label };
          const props = { ...base, "aria-label": label };
          return <span {...props} />;
        }
      `),
    ).toHaveLength(1);
  });

  it("allows tip() spreads on DOM elements and title spreads on React components", () => {
    expect(
      lint(`
        const tip = (s: string) => ({ "data-tip": "", "aria-description": s });
        export function A({ label }: { label: string }) {
          const triggerProps = { type: "button" as const, ...tip(label) };
          return <button {...triggerProps} />;
        }
      `),
    ).toHaveLength(0);
    expect(
      lint(`
        const Dialog = (_p: { title: string }) => null;
        export function A() {
          const props = { title: "Confirm" };
          return <Dialog {...props} />;
        }
      `),
    ).toHaveLength(0);
  });
});
