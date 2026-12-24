import { beforeAll, describe, expect, it } from "vitest";

import i18n, { initI18n } from "../../i18n";
import { type Waiting } from "../../lib/api";
import { waitingText } from "./format";

const w = (what: string) => ({ kind: "wakeup", what, card: null }) as Waiting;

describe("what a member waits for", () => {
  beforeAll(() => initI18n("zh-CN"));

  it("says 等 once, also when the note begins with it", () => {
    expect(waitingText(w("等 cargo build"))).toBe("等 cargo build");
    expect(waitingText(w("cargo build"))).toBe("等 cargo build");
    expect(waitingText(w("waitress tests"))).toBe("等 waitress tests");
    expect(waitingText(w(""))).toBe(i18n.t("members:waiting.wakeup"));
  });
});
