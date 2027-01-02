import { describe, expect, it } from "vitest";

import { diffBaseline } from "./baseline.mjs";
import { flattenKnipReport } from "./check-knip.mjs";

describe("check-knip shrink-only baseline", () => {
  it("flattens and sorts knip JSON findings stably", () => {
    const report = {
      issues: [
        {
          file: "src/ui/Label.tsx",
          files: [{ name: "src/ui/Label.tsx" }],
        },
        {
          file: "package.json",
          dependencies: [{ name: "motion" }],
        },
        {
          file: "src/lib/api.ts",
          exports: [{ name: "STATUSES" }],
          types: [{ name: "Ask" }],
        },
      ],
    };
    expect(flattenKnipReport(report)).toEqual([
      "dep:package.json:motion",
      "export:src/lib/api.ts:STATUSES",
      "file:src/ui/Label.tsx",
      "type:src/lib/api.ts:Ask",
    ]);
  });

  it("flags new findings and stale baseline entries", () => {
    const baseline = ["file:src/old.tsx", "export:src/a.ts:kept"];
    const current = ["export:src/a.ts:kept", "export:src/b.ts:newUnused"];
    expect(diffBaseline(current, baseline)).toEqual({
      added: ["export:src/b.ts:newUnused"],
      stale: ["file:src/old.tsx"],
    });
  });
});
