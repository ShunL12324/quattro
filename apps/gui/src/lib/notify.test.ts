import { describe, expect, it } from "vitest";

import { initialPrefs, setPref, shouldNotifyMessage } from "./prefs";

const chat = { kind: "chat", sender: "mira", mentions: [] };
const mention = { kind: "chat", sender: "mira", mentions: ["boss"] };
const ask = { kind: "ask", sender: "lead", mentions: [] };
const own = { kind: "chat", sender: "boss", mentions: ["boss"] };
const sys = { kind: "system", sender: "system", mentions: ["boss"] };

describe("shouldNotifyMessage", () => {
  it("notifies for every non-system, non-boss message under 'all'", () => {
    expect(shouldNotifyMessage(chat, "all")).toBe(true);
    expect(shouldNotifyMessage(mention, "all")).toBe(true);
    expect(shouldNotifyMessage(ask, "all")).toBe(true);
    expect(shouldNotifyMessage(own, "all")).toBe(false);
    expect(shouldNotifyMessage(sys, "all")).toBe(false);
  });

  it("notifies only for @boss mentions and asks under 'mentions'", () => {
    expect(shouldNotifyMessage(chat, "mentions")).toBe(false);
    expect(shouldNotifyMessage(mention, "mentions")).toBe(true);
    expect(shouldNotifyMessage(ask, "mentions")).toBe(true);
    expect(shouldNotifyMessage(own, "mentions")).toBe(false);
    expect(shouldNotifyMessage(sys, "mentions")).toBe(false);
  });

  it("suppresses all desktop notifications under 'mute'", () => {
    expect(shouldNotifyMessage(chat, "mute")).toBe(false);
    expect(shouldNotifyMessage(mention, "mute")).toBe(false);
    expect(shouldNotifyMessage(ask, "mute")).toBe(false);
  });

  it("persists notify and notifySound preferences", () => {
    setPref("notify", "all");
    setPref("notifySound", false);
    expect(initialPrefs().notify).toBe("all");
    expect(initialPrefs().notifySound).toBe(false);
    setPref("notify", "mentions");
    setPref("notifySound", true);
  });
});
