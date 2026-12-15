// @vitest-environment node
// The design-tokens rule: design values pass, drift fails.
import stylelint from "stylelint";
import { describe, expect, it } from "vitest";

const config = { plugins: ["./scripts/stylelint-design-tokens.mjs"], rules: { "quattro/design-tokens": true } };
const problems = async (code) => {
  const { results } = await stylelint.lint({ code, config, codeFilename: "src/x.css" });
  return results[0].warnings.map((w) => w.text.split(/ in "| is /)[0]);
};

// stylelint loads its whole config on the first lint: slow while `pnpm check` runs tsc and eslint alongside
describe("quattro/design-tokens", { timeout: 30000 }, () => {
  it("accepts tokens, the design's own literals and keywords", async () => {
    const css = `.a {
      padding: var(--sm) var(--md); margin: 0 calc(-1 * var(--xs)); gap: var(--tight);
      border-radius: var(--r-card); color: var(--text-2); background: transparent;
      font: var(--meta); font-weight: 600; z-index: var(--z-menu);
      transition: opacity var(--fade) var(--ease);
      animation: turn 0.9s linear infinite;
      mask-image: linear-gradient(#000, transparent);
    }
    .b { border-radius: 4px; font-size: 12px; box-shadow: 0 1px 3px #0001; }`;
    expect(await problems(css)).toEqual([]);
  });

  it("rejects off-scale spacing, radii, type, colours, timings and layers", async () => {
    const css = `.a {
      padding: 7px; gap: 8px; border-radius: 9px; font-size: 10px; line-height: 1.6;
      color: #123456; transition: opacity 115ms cubic-bezier(0.1, 0, 0.2, 1); z-index: 60;
      font-weight: 700;
    }`;
    expect(await problems(css)).toEqual([
      "7px",
      "8px",
      "9px",
      "10px",
      "1.6",
      "#123456",
      "115ms",
      "cubic-bezier(0.1, 0, 0.2, 1)",
      "60",
      "700",
    ]);
  });

  it("keeps type on the scale: two weights, the --text-* sizes", async () => {
    expect(
      await problems(".a { font-weight: 400; font-size: 14px; } .b { font-weight: 600; font-size: 12px; }"),
    ).toEqual([]);
    expect(await problems(".a { font-weight: 500; font-size: 17px; } .b { font-size: 19px; }")).toEqual([
      "500",
      "17px",
      "19px",
    ]);
  });

  it("rejects legacy aliases and custom properties nobody defines", async () => {
    expect(await problems(".a { line-height: var(--lh-xs); color: var(--nope); }")).toEqual(["--lh-xs", "--nope"]);
  });
});
