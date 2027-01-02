// What somebody is at, said as one would say it of a colleague: no file name, no command, no address.
import type { Action } from "../../lib/api";
import { fileKind } from "../../lib/fileKind";

export type Deed = "code" | "doc" | "test" | "page" | "look";

const TEST = /\b(tests?|vitest|jest|pytest|nextest|clippy|eslint|lint|tsc|check)\b/i;
const PAGE = /\b(playwright|puppeteer|chromium)\b/i;
const HERE = /\b(localhost|127\.0\.0\.1)\b|^file:/i;

/** Null when the step says too little: then they are just at it. */
export function deedOf({ kind, target }: Action): Deed | null {
  switch (kind) {
    case "edit":
    case "write": {
      const file = target && fileKind(target.replace(/\\/g, "/"));
      return file === "doc" ? "doc" : file === "code" || file === "config" ? "code" : null;
    }
    case "run":
      return PAGE.test(target) ? "page" : TEST.test(target) ? "test" : null;
    case "web":
      return HERE.test(target) ? "page" : "look";
    case "read":
    case "search":
      return "look";
    case "think":
    case "tool":
      return null;
  }
}
