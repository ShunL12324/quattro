import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { afterEach, describe, expect, it } from "vitest";

import rule from "./eslint-no-import-cycle.mjs";

const dirs = [];

function makeFixture(files) {
  const root = mkdtempSync(join(tmpdir(), "quattro-cycle-"));
  dirs.push(root);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(root, name), content, "utf8");
  }
  return root;
}

function lintFile(root, name, code) {
  const linter = new Linter({ cwd: root });
  return linter.verify(
    code,
    [
      {
        files: ["**/*.{ts,tsx}"],
        languageOptions: { parser: tseslint.parser, ecmaVersion: 2022, sourceType: "module" },
        plugins: { quattro: { rules: { "no-import-cycle": rule } } },
        rules: { "quattro/no-import-cycle": ["error", { srcRoot: root, cache: false }] },
      },
    ],
    { filename: join(root, name) },
  );
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

describe("quattro/no-import-cycle", () => {
  it("reports a direct runtime cycle", () => {
    const a = 'import { b } from "./b";\nexport const a = b;\n';
    const b = 'import { a } from "./a";\nexport const b = a;\n';
    const root = makeFixture({ "a.ts": a, "b.ts": b });

    const msgs = lintFile(root, "a.ts", a);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].message).toContain("a.ts -> b.ts -> a.ts");
  });

  it("ignores type-only imports and inline type specifiers", () => {
    const a = 'import { b } from "./b";\nexport interface A { x: number }\nexport const a = b;\n';
    const b =
      'import type { A } from "./a";\nimport { type A as A2 } from "./a";\nexport const b: A | A2 = { x: 1 };\n';
    const root = makeFixture({ "a.ts": a, "b.ts": b });

    expect(lintFile(root, "a.ts", a)).toEqual([]);
    expect(lintFile(root, "b.ts", b)).toEqual([]);
  });

  it("catches cycles through re-exports and dynamic imports", () => {
    const a = 'export { b } from "./b";\nexport const a = 1;\n';
    const b = 'export const b = () => import("./c");\n';
    const c = 'import { a } from "./a";\nexport const c = a;\n';
    const root = makeFixture({ "a.ts": a, "b.ts": b, "c.ts": c });

    const msgs = lintFile(root, "a.ts", a);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].message).toContain("a.ts -> b.ts -> c.ts -> a.ts");
  });
});
