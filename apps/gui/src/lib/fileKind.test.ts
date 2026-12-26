// A file's kind by its name: the glyph and tone the file rows draw it with.
import { describe, expect, it } from "vitest";

import { fileKind, isImageFile, isVideoFile, kindIcon } from "./fileKind";

describe("fileKind", () => {
  it("reads the extension, any case, dotfiles by name", () => {
    expect(fileKind("src/App.TSX")).toBe("code");
    expect(fileKind("README.md")).toBe("doc");
    expect(fileKind("pnpm-lock.yaml")).toBe("config");
    expect(fileKind(".gitignore")).toBe("config");
    expect(fileKind("cover.PNG")).toBe("image");
    expect(fileKind("clip.MP4")).toBe("video");
    expect(fileKind("demo.webm")).toBe("video");
    expect(fileKind("take.mov")).toBe("video");
    expect(fileKind("build.tar.gz")).toBe("archive");
    expect(fileKind("LICENSE")).toBe("other");
    expect(fileKind("orders of the week.csv")).toBe("other");
    expect(fileKind("report.TSV")).toBe("other");
    expect(fileKind("src", true)).toBe("folder");
  });

  it("draws an open folder open and maps video kind to video icon", () => {
    expect(kindIcon("folder", true)).toBe("folder-open");
    expect(kindIcon("doc")).toBe("book");
    expect(kindIcon("video")).toBe("video");
    expect(kindIcon("other")).toBe("file");
  });

  it("identifies inline-playable images and videos", () => {
    expect(isImageFile("a.png")).toBe(true);
    expect(isImageFile("a.mp4")).toBe(false);
    expect(isVideoFile("a.mp4")).toBe(true);
    expect(isVideoFile("a.M4V")).toBe(true);
    expect(isVideoFile("a.webm")).toBe(true);
    expect(isVideoFile("a.mov")).toBe(true);
    expect(isVideoFile("a.avi")).toBe(false);
  });
});
