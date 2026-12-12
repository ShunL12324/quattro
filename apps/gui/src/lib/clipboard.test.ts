// Pasted files as paths: how they are written, and where they land in the draft.
import { describe, expect, it } from "vitest";

import { insertPiece, pathsText } from "./clipboard";

describe("pasted paths", () => {
  it("quotes only the paths with spaces", () => {
    expect(pathsText(["C:\\clips\\a.mp4", "C:\\My Videos\\b.mp4"])).toBe('C:\\clips\\a.mp4 "C:\\My Videos\\b.mp4"');
  });

  it("sets the paths apart from the words around the caret", () => {
    expect(insertPiece("look at", 7, 7, "C:\\a.mp4")).toEqual({ text: "look at C:\\a.mp4 ", caret: 17 });
    expect(insertPiece("see  please", 4, 4, "/a")).toEqual({ text: "see /a please", caret: 6 });
    expect(insertPiece("", 0, 0, "/a")).toEqual({ text: "/a ", caret: 3 });
    expect(insertPiece("replace THIS now", 8, 12, "/a")).toEqual({ text: "replace /a now", caret: 10 });
  });
});
