import { expect, test } from "vitest";

import type { Action } from "../../lib/api";
import { deedOf } from "./deed";

test.each<[Action["kind"], string, string | null]>([
  ["edit", "src/clouds.ts", "code"],
  ["edit", "C:\\shop\\src\\cart.rs", "code"],
  ["write", "docs/help.md", "doc"],
  ["edit", "", null],
  ["write", "logo.png", null],
  ["run", "cargo test --all", "test"],
  ["run", "pnpm check", "test"],
  ["run", "npx playwright test", "page"],
  ["run", "node build.mjs", null],
  ["web", "http://localhost:5173/cart", "page"],
  ["web", "https://example.com", "look"],
  ["read", "src/clouds.ts", "look"],
  ["search", "price", "look"],
  ["think", "", null],
  ["tool", "Skill", null],
])("%s %s is %s", (kind, target, deed) => {
  expect(deedOf({ kind, target })).toBe(deed);
});
