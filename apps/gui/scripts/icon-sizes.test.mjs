// An icon has one of the sizes named in design/ (page-rules.md). In the app the type of `<Icon size>`
// refuses a number; here the names are held to the tokens, and the handbook's pages to the names.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

const design = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "design");
// one pair of brackets inside the call is enough for every call there is
const byHand = /(?<![\w.$])(?:Q\.)?[Ii]\((?:[^()]|\([^()]*\))*[,:]\s*\d+\s*\)|data-i="[^"]*" data-size="\d+"/g;

test("the sizes CSS lines up with are the ones drawn", () => {
  const sizesIn = (text, pattern) => Object.fromEntries([...text.matchAll(pattern)].map((m) => [m[1], Number(m[2])]));
  const tokens = sizesIn(readFileSync(join(design, "css", "tokens.css"), "utf8"), /--icon-(\w+): (\d+)px/g);
  const [, drawn] = /const SIZES = \{([^}]+)\}/.exec(readFileSync(join(design, "js", "lib", "icons.js"), "utf8"));
  expect(Object.keys(tokens)).not.toEqual([]);
  expect(sizesIn(drawn, /(\w+): (\d+)/g)).toMatchObject(tokens);
});

test("the handbook draws icons in the named sizes only", () => {
  expect('i("add", 15)'.match(byHand)).toHaveLength(1);
  expect('i(name, small("mini") ? 15 : 18)'.match(byHand)).toHaveLength(1);
  const pages = readdirSync(join(design, "js"), { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".js"),
  );
  const found = pages.flatMap((file) =>
    [...readFileSync(join(design, "js", file), "utf8").matchAll(byHand)].map(([call]) => `${file}: ${call}`),
  );
  expect(found).toEqual([]);
});
