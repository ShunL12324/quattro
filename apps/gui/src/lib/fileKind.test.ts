// A file's kind by its name: the glyph and tone the file rows draw it with.
import { describe, expect, it } from "vitest";

import { fileKind, kindIcon } from "./fileKind";

describe("fileKind", () => {
  it("reads the extension, any case, dotfiles by name", () => {
    expect(fileKind("src/App.TSX")).toBe("code");
    expect(fileKind("README.md")).toBe("doc");
    expect(fileKind("pnpm-lock.yaml")).toBe("config");
    expect(fileKind(".gitignore")).toBe("config");
    expect(fileKind("cover.PNG")).toBe("image");
    expect(fileKind("build.tar.gz")).toBe("archive");
    expect(fileKind("LICENSE")).toBe("other");
    expect(fileKind("src", true)).toBe("folder");
  });

  it("draws an open folder open", () => {
    expect(kindIcon("folder", true)).toBe("folder-open");
    expect(kindIcon("doc")).toBe("book");
  });
});
