import { describe, expect, it } from "vitest";

import { shellWord } from "./launchArgs";

/** Exact JS mirror of `crates/quattro/src/engine/launch.rs::split_args`. */
function splitArgs(line: string): string[] {
  const args: string[] = [];
  let cur: string | null = null;
  let quote: "'" | '"' | null = null;
  for (const c of line) {
    if (quote !== null) {
      if (c === quote) quote = null;
      else cur = (cur ?? "") + c;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur ??= "";
    } else if (/\s/.test(c)) {
      if (cur !== null) {
        args.push(cur);
        cur = null;
      }
    } else {
      cur = (cur ?? "") + c;
    }
  }
  if (quote !== null) throw new Error(`a ${quote} quote is not closed`);
  if (cur !== null) args.push(cur);
  return args;
}

describe("shellWord", () => {
  const roundTrip = (words: string[]) => splitArgs(words.map(shellWord).join(" ").trim());

  it("keeps plain words and Windows backslash paths unquoted", () => {
    expect(shellWord("--verbose")).toBe("--verbose");
    expect(shellWord("C:\\Users\\Alice\\tool.exe")).toBe("C:\\Users\\Alice\\tool.exe");
    expect(roundTrip(["--path", "C:\\Users\\Alice\\tool.exe", "C:\\Program Files\\tool\\"])).toEqual([
      "--path",
      "C:\\Users\\Alice\\tool.exe",
      "C:\\Program Files\\tool\\",
    ]);
  });

  it("round-trips empty strings, whitespace, apostrophes, double quotes, and mixed quotes", () => {
    const cases: string[][] = [
      [],
      [""],
      ["", "a", ""],
      [" ", "\t"],
      ["don't", "it's here", "'", "''"],
      ['say "hi"', '"', '""', '--msg="a b"'],
      [`it's "fine"`, `'"'`, `"'"'"`, `a\\b 'c' "d"\\`],
      ["--flag", "", "don't", 'say "hi"', `both 'and' "quotes"\\`, "C:\\My Docs\\"],
    ];
    for (const words of cases) {
      expect(roundTrip(words)).toEqual(words);
    }
  });
});
