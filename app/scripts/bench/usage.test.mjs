import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

import { priced, usage } from "./usage.mjs";

it("prices what is cached for five minutes and for an hour apart, each response once", () => {
  const all = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  fs.mkdirSync(path.join(all, "x-bench-1"));
  const line = (id, written, written5m, output) => {
    const cache_creation = { ephemeral_5m_input_tokens: written5m, ephemeral_1h_input_tokens: written - written5m };
    const tokens = { input_tokens: 2, cache_creation_input_tokens: written, cache_read_input_tokens: 200 };
    const usage = { ...tokens, output_tokens: output, cache_creation };
    return JSON.stringify({ type: "assistant", message: { id, model: "m", usage } });
  };
  const lines = [line("a", 1000, 0, 1), line("a", 1000, 0, 10), line("b", 400, 400, 20)];
  fs.writeFileSync(path.join(all, "x-bench-1", "s.jsonl"), lines.join("\n"));
  const used = usage("bench-1", all);
  expect(used).toMatchObject({ calls: 2, fresh: 4, written: 1400, written5m: 400, cached: 400, output: 30 });
  expect(priced(used)).toBe(4 + 2000 + 500 + 20 + 150);
  fs.rmSync(all, { recursive: true });
});
