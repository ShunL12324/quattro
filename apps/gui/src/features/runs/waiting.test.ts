import { beforeAll, describe, expect, it } from "vitest";

import { initI18n } from "../../i18n";
import { type Waiting } from "../../lib/api";
import { waitingText } from "./format";

const w = (what: string) => ({ kind: "wakeup", what, card: null }) as Waiting;

describe("what a member waits for", () => {
  beforeAll(() => initI18n("en"));

  it("says so once, also when the note begins with it", () => {
    expect(waitingText(w("Waiting for cargo build"))).toBe("Waiting for cargo build");
    expect(waitingText(w("cargo build"))).toBe("Waits on cargo build");
    expect(waitingText(w("waitress tests"))).toBe("Waits on waitress tests");
    expect(waitingText(w(""))).toBe("Waits for a wake-up");
    const place = { ...w("a free place: this computer is short of memory"), kind: "memory" } as Waiting;
    expect(waitingText(place)).toBe("Waiting for a free place: memory is short");
  });
});
