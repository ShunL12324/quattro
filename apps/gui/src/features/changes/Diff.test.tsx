import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { Diff } from "./Diff";
import { parseDiff, type View, VIEWS } from "./parse";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../design", () => ({ Avatar: () => null, Icon: () => null }));

const TEXT = parseDiff(
  "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n",
);
const PICTURE = parseDiff(
  "diff --git a/logo.png b/logo.png\nindex 1..2\nBinary files a/logo.png and b/logo.png differ\n",
);
const draw = (parsed: typeof TEXT, view: View, names: boolean) =>
  renderToStaticMarkup(<Diff parsed={parsed} view={view} names={names} />);

describe("a diff of one file", () => {
  it("names the file in every view when the title does not", () => {
    for (const view of VIEWS) expect(draw(TEXT, view, true)).toContain("src/a.ts");
    expect(draw(PICTURE, "join", true)).toContain("logo.png");
  });

  it("does not say the name again when the title is the file's", () => {
    for (const view of VIEWS) expect(draw(TEXT, view, false)).not.toContain("src/a.ts");
  });
});
