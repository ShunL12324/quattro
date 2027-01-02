// @vitest-environment node
// The role rule: components draw surfaces, lines, shadows and corners with role tokens alone.
import stylelint from "stylelint";
import { describe, expect, it } from "vitest";

const config = {
  plugins: ["./scripts/stylelint-surface-roles.mjs"],
  rules: { "quattro/surface-roles": true },
};
const problems = async (code) => {
  const { results } = await stylelint.lint({ code, config, codeFilename: "x.css" });
  return results[0].warnings.map((w) => w.text.split(" in ")[0]);
};

describe("quattro/surface-roles", { timeout: 30000 }, () => {
  it("accepts roles, and nothing at all", async () => {
    const css = `.a { background: var(--surface-card); box-shadow: var(--edge-pill), var(--depth-pill); }
      .b { border: 0; border-top: var(--divider-row); border-radius: 0 var(--r-column) var(--r-column) 0; }
      .c { background: none; box-shadow: none; border-radius: 50%; outline: var(--focus-ring); }
      .d { color: var(--ink); --behind: var(--surface-side); }
      @media (forced-colors: active) { .e { outline: 1px solid Highlight; } }`;
    expect(await problems(css)).toEqual([]);
  });

  it("leaves a retired corner to quattro/design-tokens, which names what took its place", async () => {
    expect(await problems(".a { border-radius: var(--r-button); }")).toEqual([]);
  });

  it("rejects values, a corner that is not on the list and the palette behind the roles", async () => {
    const css = `.a { background: var(--well); }
      .b { background: var(--surface-lift); }
      .c { background: color-mix(in srgb, var(--ink) 6%, transparent); }
      .d { box-shadow: var(--depth-menu), 0 1px 2px #0003; }
      .e { border-top: var(--stroke) solid var(--seam); }
      .f { border-radius: var(--r-task-new); }
      .g { border-radius: 6px; }`;
    expect(await problems(css)).toEqual([
      "var(--well)",
      "var(--surface-lift)",
      "color-mix(in srgb, var(--ink) 6%, transparent)",
      "1px",
      "var(--stroke)",
      "var(--r-task-new)",
      "6px",
    ]);
  });
});
