import { beforeAll, describe, expect, it } from "vitest";

import { initI18n } from "../../i18n";
import { type Waiting } from "../../lib/api";
import { waitingText } from "./format";

const w = (what: string) => ({ kind: "wakeup", what, card: null }) as Waiting;

describe("what a member waits for", () => {
  beforeAll(() => initI18n("en"));

  it("says so once, also when the note begins with it", () => {
    expect(waitingText(w("Waiting for cargo build"))).toBe("Waiting for cargo build");
    expect(waitingText(w("cargo build"))).toBe("Waits for cargo build");
    expect(waitingText(w("waitress tests"))).toBe("Waits for waitress tests");
    expect(waitingText(w(""))).toBe("Waits for a wake-up");
    const place = { ...w("a free place: this computer is short of memory"), kind: "memory" } as Waiting;
    expect(waitingText(place)).toBe("Queued: memory is short");
    expect(waitingText(place, true)).toBe("Queued");
    expect(waitingText(w("a long note"), true)).toBe("Waits for a condition");
    expect(waitingText({ ...w("a long note"), until: null }, true)).toBe("Waits for a condition");
    const now = Date.parse("2027-01-01T12:00:00Z");
    expect(waitingText({ ...w("check again"), until: "2027-01-01T14:15:00Z" }, true, now)).toBe("Back in 2 h");
    expect(waitingText({ ...w("check again"), until: "2027-01-01T11:59:00Z" }, true, now)).toBe("Back soon");
    expect(waitingText({ ...w("cargo build"), kind: "process" }, true)).toBe("Waits for cargo build");
    expect(waitingText({ ...w("Checkout"), kind: "card", card: 42 }, true)).toBe("Waits for Checkout");
    expect(waitingText({ ...w("Checkout"), kind: "card", card: 42 })).toBe("Waiting for #42 Checkout");
  });
});
