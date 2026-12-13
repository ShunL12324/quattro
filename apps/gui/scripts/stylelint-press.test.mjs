// @vitest-environment node
// The press rule: a pressed control may change colour, never move or resize.
import stylelint from "stylelint";
import { describe, expect, it } from "vitest";

const config = { plugins: ["./scripts/stylelint-press.mjs"], rules: { "quattro/press-color-only": true } };
const problems = async (code) => {
  const { results } = await stylelint.lint({ code, config, codeFilename: "x.css" });
  return results[0].warnings.map((w) => w.text.split('"')[1]);
};

// stylelint loads its whole config on the first lint: slow while `pnpm check` runs everything at once
describe("quattro/press-color-only", { timeout: 30000 }, () => {
  it("accepts colour changes on press and resets of motion", async () => {
    const css = `.btn:active { background: var(--surface-press); color: var(--text-1); }
      :is(.seg button, .group-row):not(:disabled):active { translate: none; scale: none; }
      .btn:hover { translate: 0 -1px; }`;
    expect(await problems(css)).toEqual([]);
  });

  it("rejects moving or resizing on press, also in the handbook's .pressed specimen", async () => {
    const css = `.btn:not(:disabled):active { scale: 0.975; translate: 0 1px; }
      .tool:active svg { transform: rotate(4deg); }
      .btn.pressed { zoom: 0.98; }`;
    expect(await problems(css)).toEqual(["scale", "translate", "transform", "zoom"]);
  });
});
