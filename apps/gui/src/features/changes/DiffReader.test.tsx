import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import type { DiffText } from "../../lib/api";
import { DiffReader } from "./DiffReader";

vi.mock("../../design", () => ({ Icon: () => null }));
vi.mock("../panel/DetailPage", () => ({
  DetailPage: ({ title }: { title: React.ReactNode }) => <h2>{title}</h2>,
}));

const NAME = "a.txt";
const HEAD = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,7000 +1,7000 @@\n-one\n-two\n+three\n";
const CUT = `${HEAD}… (diff truncated)`;
const title = (value: DiffText) => {
  const item = { key: NAME, title: () => NAME, sub: () => "", load: async () => value };
  const detail = { shown: { item, value }, retry: () => {} } as unknown as Parameters<typeof DiffReader>[0]["detail"];
  const html = renderToStaticMarkup(<DiffReader groupId={1} back="" detail={detail} />);
  return /<h2[^>]*>(.*?)<\/h2>/.exec(html)![1].replace(/<[^>]*>/g, "");
};

it("says how much the whole change is, not how much of it is shown", () => {
  expect(title({ text: CUT, added: 7000, removed: 7000 })).toBe("a.txt +7000−7000");
  // an older daemon counts nothing: the lines are counted here, unless some are left out
  expect(title({ text: HEAD })).toBe("a.txt +1−2");
  expect(title({ text: CUT })).toBe("a.txt");
});
