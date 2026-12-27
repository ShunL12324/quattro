import { describe, expect, it } from "vitest";

import {
  CHAT_SIZE_MAX,
  CHAT_SIZE_MIN,
  clampFontSize,
  DEFAULT_CHAT_SIZE,
  DEFAULT_UI_SIZE,
  initialPrefs,
  setPref,
  shouldNotifyMessage,
  UI_SIZE_MAX,
  UI_SIZE_MIN,
} from "./prefs";

const chat = { kind: "chat" as const, sender: "mira", mentions: [] };
const mention = { kind: "chat" as const, sender: "mira", mentions: ["boss"] };
const ask = { kind: "ask" as const, sender: "lead", mentions: [] };
const own = { kind: "chat" as const, sender: "boss", mentions: ["boss"] };
const sys = { kind: "system" as const, sender: "system", mentions: ["boss"] };
const aside = { kind: "aside" as const, sender: "mira", mentions: ["boss"] };

describe("shouldNotifyMessage", () => {
  it("notifies only for non-boss chat and ask messages under 'all'", () => {
    expect(shouldNotifyMessage(chat, "all")).toBe(true);
    expect(shouldNotifyMessage(mention, "all")).toBe(true);
    expect(shouldNotifyMessage(ask, "all")).toBe(true);
    expect(shouldNotifyMessage(own, "all")).toBe(false);
    expect(shouldNotifyMessage(sys, "all")).toBe(false);
    expect(shouldNotifyMessage(aside, "all")).toBe(false);
  });

  it("notifies only for @boss chat mentions and asks under 'mentions'", () => {
    expect(shouldNotifyMessage(chat, "mentions")).toBe(false);
    expect(shouldNotifyMessage(mention, "mentions")).toBe(true);
    expect(shouldNotifyMessage(ask, "mentions")).toBe(true);
    expect(shouldNotifyMessage(own, "mentions")).toBe(false);
    expect(shouldNotifyMessage(sys, "mentions")).toBe(false);
    expect(shouldNotifyMessage(aside, "mentions")).toBe(false);
  });

  it("suppresses all desktop notifications under 'mute'", () => {
    expect(shouldNotifyMessage(chat, "mute")).toBe(false);
    expect(shouldNotifyMessage(mention, "mute")).toBe(false);
    expect(shouldNotifyMessage(ask, "mute")).toBe(false);
    expect(shouldNotifyMessage(sys, "mute")).toBe(false);
    expect(shouldNotifyMessage(aside, "mute")).toBe(false);
  });

  it("persists notify and notifySound preferences", () => {
    setPref("notify", "all");
    setPref("notifySound", false);
    expect(initialPrefs().notify).toBe("all");
    expect(initialPrefs().notifySound).toBe(false);
    setPref("notify", "mentions");
    setPref("notifySound", true);
  });

  it("clamps, persists, and applies UI and chat font sizes to root CSS variables", () => {
    expect(clampFontSize("10", UI_SIZE_MIN, UI_SIZE_MAX, DEFAULT_UI_SIZE)).toBe(UI_SIZE_MIN);
    expect(clampFontSize("99", CHAT_SIZE_MIN, CHAT_SIZE_MAX, DEFAULT_CHAT_SIZE)).toBe(CHAT_SIZE_MAX);
    expect(clampFontSize("bad", UI_SIZE_MIN, UI_SIZE_MAX, DEFAULT_UI_SIZE)).toBe(DEFAULT_UI_SIZE);

    setPref("uiSize", 16);
    setPref("chatSize", 20);
    expect(initialPrefs().uiSize).toBe(16);
    expect(initialPrefs().chatSize).toBe(20);
    expect(document.documentElement.style.getPropertyValue("--ui-size")).toBe("16px");
    expect(document.documentElement.style.getPropertyValue("--chat-size")).toBe("20px");

    setPref("uiSize", DEFAULT_UI_SIZE);
    setPref("chatSize", DEFAULT_CHAT_SIZE);
    expect(document.documentElement.style.getPropertyValue("--ui-size")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--chat-size")).toBe("");
  });
});
