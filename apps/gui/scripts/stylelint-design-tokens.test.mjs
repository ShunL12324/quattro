// @vitest-environment node
// The design-tokens rule: tokens pass; literals, retired names and names nobody defines fail, in the app and in
// design/css alike.
import { readFileSync } from "node:fs";

import stylelint from "stylelint";
import { describe, expect, it } from "vitest";

import { CORNERS, RETIRED } from "./design-names.mjs";

const config = { plugins: ["./scripts/stylelint-design-tokens.mjs"], rules: { "quattro/design-tokens": true } };
const textsOf = async (code, options = { config, codeFilename: "src/x.css" }) => {
  const { results } = await stylelint.lint({ code, ...options });
  return results[0].warnings.map((w) => w.text.replace(/ \(quattro.*$/, ""));
};
const problems = async (code, options) => (await textsOf(code, options)).map((t) => t.split(/ in "| is /)[0]);

// stylelint loads its whole config on the first lint: slow while `pnpm check` runs tsc and eslint alongside
describe("quattro/design-tokens", { timeout: 30000 }, () => {
  it("accepts tokens, keywords and zero", async () => {
    const css = `.a {
      padding: var(--u4) var(--u5); margin: 0 calc(-1 * var(--u2)); gap: 0px;
      border-radius: var(--r-card); color: var(--muted); background: transparent;
      font: var(--meta); font-weight: 600; z-index: var(--z-menu); min-height: var(--row);
      transition: opacity var(--fade) var(--ease);
      animation: turn 0.9s linear infinite;
      mask-image: linear-gradient(#000, transparent);
    }
    .b { font-size: 12px; z-index: -1; line-height: 1; }`;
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

  it("does not take a literal because the kit has it", async () => {
    // 10px corners, 300ms and layer 2 stood in design/css when this came in
    expect(await problems(".a { border-radius: 10px; animation: in 300ms; z-index: 2; background: #fff; }")).toEqual([
      "10px",
      "300ms",
      "2",
      "#fff",
    ]);
  });

  it("checks design/css like the app, all but the tokens", async () => {
    const at = (sheet) => ({
      configFile: "stylelint.design.config.mjs",
      codeFilename: `../../design/css/${sheet}.css`,
    });
    const css = ".a { padding: 7px; z-index: 5; }";
    expect(await problems(css, at("tasks"))).toEqual(["7px", "5"]);
    expect(await problems(css, at("doc"))).toEqual(["7px", "5"]);
    expect(await problems(css, at("tokens"))).toEqual([]);
  });

  it("rejects a hand-written height of a row or a mark, and leaves the size of a part of the window", async () => {
    expect(await problems(".a { height: 30px; min-height: 2rem; max-height: calc(100% - 12px); }")).toEqual([
      "30px",
      "2rem",
      "12px",
    ]);
    expect(await problems(".a { min-height: 64px; max-height: 320px; height: 1.5em; block-size: 100%; }")).toEqual([]);
  });

  it("rejects a literal behind a custom property or as its fallback", async () => {
    expect(await problems(".a { --own-h: 37px; height: var(--own-h); }")).toEqual(["37px"]);
    expect(await problems(".a { --own-w: 37px; width: var(--own-w); }")).toEqual([]);
    expect(await problems(".a { --own-h: var(--row); height: var(--own-h, 37px); }")).toEqual(["37px"]);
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

  it("rejects a retired name and says what took its place, and a name nobody defines", async () => {
    expect(await textsOf(".a { padding: var(--sm); color: var(--dim); --regular: 0; }")).toEqual([
      "--sm is retired: use --u4",
      "--dim is retired: use --muted",
      "--regular is retired: use --hit",
    ]);
    expect(await problems(".a { color: var(--nope); }")).toEqual(["--nope"]);
  });

  it("names a token that is there for each retired one", () => {
    const tokens = readFileSync("../../design/css/tokens.css", "utf8");
    const there = (name) => tokens.includes(`  ${name}:`) && !RETIRED.has(name);
    expect(CORNERS.filter((name) => !there(name))).toEqual([]);
    const uses = [...RETIRED.values()].flatMap((use) => use.match(/--[\w-]+/g) ?? []);
    expect(uses.filter((name) => !there(name))).toEqual([]);
  });
});
