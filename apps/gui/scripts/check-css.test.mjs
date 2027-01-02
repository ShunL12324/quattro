// @vitest-environment node
// What check-css.mjs finds over all sheets at once, and a baseline that can only shrink.
import { describe, expect, it } from "vitest";

import { diffCounts, pruneCounts } from "./baseline.mjs";
import { counted } from "./check-css.mjs";
import { classUse, deadClasses, deadTokens, retiredInCode, textsOf } from "./css-dead.mjs";

const faultsOf = (found) => found.map((f) => f.fault);

describe("dead classes", () => {
  const dead = (css, code) => faultsOf(deadClasses([{ file: "x.css", css }], classUse(textsOf(code))));

  it("finds a class no source names, and not one in a comment or an import", () => {
    const code = `import "./gone"; // .gone\nconst a = <p className="here" />;`;
    expect(dead(".here { top: 0 } .here .gone { top: 0 }", code)).toEqual(["dead class .gone"]);
  });

  it("knows classes from strings, templates, object keys and markup", () => {
    const code = `
      const a = <p className={\`row \${on ? "is-on" : ""} run-\${state} \${size}-wide\`} />;
      const classes = { compact: small };
      el.innerHTML = '<b class="face quiet"></b>';`;
    expect(dead(".row.is-on, .run-failed, .big-wide, .compact, .face.quiet { top: 0 }", code)).toEqual([]);
  });
});

describe("unread tokens", () => {
  const tokens = `:root { --a: 1px; --b: var(--a); --c: 2px; --d: var(--c); --e: 3px; --sm: 8px; }`;

  it("finds one nobody reads, also when only an unread one reads it, and every retired one", () => {
    const found = deadTokens("t.css", tokens, [".x { top: var(--b) }"], [textsOf(`css.getPropertyValue("--e")`)]);
    expect(faultsOf(found)).toEqual(["unread token --c", "unread token --d", "retired token --sm"]);
  });

  it("does not count a retired one as new when its last reader goes", () => {
    const before = deadTokens("t.css", tokens, [".x { top: var(--sm) }"], []);
    const after = deadTokens("t.css", tokens, [], []);
    expect(faultsOf(after)).toEqual(expect.arrayContaining(faultsOf(before)));
    expect(faultsOf(before)).toContain("retired token --sm");
  });
});

it("finds a retired name in code", () => {
  expect(faultsOf(retiredInCode("x.tsx", textsOf(`const c = { color: "var(--dim)", top: "var(--u1)" };`)))).toEqual([
    "--dim is retired",
  ]);
});

describe("the baseline", () => {
  const was = { "a.css": { x: 2, y: 1 }, "b.css": { z: 1 } };

  it("fails on a new fault, on one more of an old one, and in a file that had none", () => {
    const { added } = diffCounts({ "a.css": { x: 3, y: 1, w: 1 }, "b.css": { z: 1 }, "c.css": { x: 1 } }, was);
    expect(added).toEqual({ "a.css": { x: 1, w: 1 }, "c.css": { x: 1 } });
  });

  it("fails on what is mended until it is taken out", () => {
    const now = { "a.css": { x: 1, y: 1 } };
    expect(diffCounts(now, was)).toEqual({ added: {}, stale: { "a.css": { x: 1 }, "b.css": { z: 1 } } });
    expect(diffCounts(now, pruneCounts(now, was))).toEqual({ added: {}, stale: {} });
  });

  it("never grows when it is pruned", () => {
    expect(pruneCounts({ "a.css": { x: 9, w: 1 }, "c.css": { x: 1 } }, was)).toEqual({ "a.css": { x: 2 } });
  });

  it("counts the same fault in one file", () => {
    const fault = (file, name) => ({ file, fault: name });
    expect(counted([fault("b", "x"), fault("a", "y"), fault("b", "x")])).toEqual({ a: { y: 1 }, b: { x: 2 } });
  });
});
