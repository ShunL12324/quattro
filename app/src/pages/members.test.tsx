// @vitest-environment happy-dom
import type { Member, Request as CoreRequest } from "@quattro/contract";
import { serve } from "@quattro/contract/fake";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { App } from "../App.tsx";
import { Connection } from "../connection.ts";
import { getText, openMembers, openSettings, Store } from "../hooks.tsx";
import { _resetPrefsForTests, getPrefs } from "../prefs.ts";
import { _resetRouteForTests, getRoute } from "../route.ts";
import { isName, modelOptions, runsOn, standing } from "./members.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = getText();

const member = (change: Partial<Member>): Member => ({
  id: 1,
  rev: 1,
  project: 1,
  name: "kai",
  form: "band",
  engine: "claude",
  model: null,
  role: "后台",
  post: null,
  left: false,
  ...change,
});

describe("what the members page works out", () => {
  it("names follow the core's rule", () => {
    for (const good of ["kai", "a", "gpt-5", "a".repeat(24)]) expect(isName(good)).toBe(true);
    for (const bad of ["", "Kai", "5a", "-a", "a b", "界面", "a".repeat(25), "kai-", "boss"])
      expect(isName(bad)).toBe(false);
  });

  it("lists who stays: no moderators, no helpers of one post, nobody who left", () => {
    const all = [member({ id: 3 }), member({ id: 4, post: 1 }), member({ id: 5, left: true }), member({ id: 2 })];
    expect(standing(all).map((m) => m.id)).toEqual([2, 3]);
  });

  it("says what runs a member", () => {
    expect(runsOn(member({}))).toBe("Claude");
    expect(runsOn(member({ engine: "agy", model: "neon" }))).toBe("Antigravity · neon");
  });

  it("offers the default first and keeps the model a member has", () => {
    const label = (m?: string) => `default ${m ?? ""}`.trim();
    const info = { engine: "claude" as const, missing: null, models: ["opus", "sonnet"] };
    const values = (kept: string | null) => modelOptions(info, kept, label).map((o) => o.value);
    expect(modelOptions(info, null, label)[0]).toEqual({ value: "", label: "default opus" });
    expect(values(null)).toEqual(["", "sonnet"]);
    expect(values("opus")).toEqual(["", "opus", "sonnet"]);
    expect(modelOptions(undefined, "old", label).map((o) => o.label)).toEqual(["default", "old"]);
  });
});

describe("members and settings on the fake core", () => {
  let core: Awaited<ReturnType<typeof serve>>;
  let store: Store;
  let connection: Connection;
  let root: Root;
  let box: HTMLElement;
  const sent: CoreRequest[] = [];

  const until = async (check: () => boolean) => {
    const end = Date.now() + 3000;
    while (!check()) {
      if (Date.now() > end) throw new Error("timed out: " + box.textContent);
      await act(() => new Promise((r) => setTimeout(r, 15)));
    }
  };
  const button = (name: string) =>
    [...document.querySelectorAll("button")]
      .filter((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)
      .at(-1)!;
  const click = (name: string) => act(async () => button(name).click());
  const type = (label: string, value: string) =>
    act(async () => {
      const el = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const names = () => [...box.querySelectorAll(".member-row b")].map((b) => b.textContent);

  beforeEach(async () => {
    localStorage.clear();
    _resetPrefsForTests();
    _resetRouteForTests({ page: "members", project: 1, member: null });
    core = await serve({ fixture: "post", pace: 5 });
    sent.length = 0;
    store = new Store();
    connection = new Connection(store, {
      resolveTarget: async () => ({ url: core.url, token: core.token }),
      storageKey: null,
      fetch: (url, init) => {
        if (String(url).endsWith("/do")) sent.push(JSON.parse(String(init?.body)) as CoreRequest);
        return fetch(url, init);
      },
    });
    box = document.body.appendChild(document.createElement("div"));
    root = createRoot(box);
    await act(async () => root.render(<App runtime={{ store, connection, pickFolder: async () => null }} />));
    await until(() => names().length === 6);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    box.remove();
    await core.close();
  });

  it("a click on a post goes there", async () => {
    const post = box.querySelector<HTMLButtonElement>(".member-posts button")!;
    await act(async () => post.click());
    expect(getRoute()).toMatchObject({ page: "post", project: 1 });
  });

  it("adds one: a wrong name stays, a taken one is said, a good one is there", async () => {
    await click(t.members.add);
    await type(t.members.name, "界面");
    await type(t.members.role, "桌面端");
    await click(t.members.add);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(t.members.nameRule);
    expect(sent).toHaveLength(0);

    await type(t.members.name, "stella");
    await click(t.members.add);
    await until(() => document.querySelector('[role="alert"]')?.textContent === t.members.nameTaken);

    await type(t.members.name, " Nova-2 ");
    await click(t.members.add);
    await until(() => !document.querySelector(".dialog"));
    expect(sent.at(-1)).toMatchObject({ do: "member", member: null, name: "nova-2", role: "桌面端", engine: "claude" });
    await until(() => names().includes("nova-2"));
  });

  it("changes one at its address, and closes it there", async () => {
    await act(async () => openMembers(1, 2));
    await type(t.members.role, "窗口");
    await click(t.members.save);
    await until(() => !document.querySelector(".dialog"));
    expect(getRoute()).toEqual({ page: "members", project: 1, member: null });
    expect(sent[0]).toMatchObject({ do: "member", member: 2, name: "mira", role: "窗口" });
    await until(() => !!box.textContent?.includes("窗口"));
  });

  it("lets one go only when asked twice", async () => {
    await act(async () => openMembers(1, 2));
    await click(t.members.leave);
    expect(sent).toHaveLength(0);
    await click(t.members.leave);
    await until(() => !names().includes("mira"));
    expect(sent[0]).toMatchObject({ do: "leave", member: 2 });
  });

  it("settings hold on this computer, and the engines say what they lack", async () => {
    await act(async () => openSettings());
    await until(() => box.querySelectorAll(".ready").length === 3);
    expect(box.querySelectorAll('.ready[data-ok="false"]')).toHaveLength(1);
    const why = t.settings.unusable.notInstalled;
    expect(box.textContent).toContain(why.what);
    expect(box.textContent).toContain(why.todo);
    expect(box.textContent).not.toContain("codex is not installed");
    await click(t.stop.own);
    expect(box.textContent).toContain("codex is not installed");
    await click(t.stop.ownClose);
    expect(box.textContent).not.toContain("codex is not installed");

    await act(async () => box.querySelectorAll<HTMLInputElement>('input[type="radio"]')[2].click());
    await act(async () => box.querySelector<HTMLInputElement>('[role="switch"]')!.click());
    expect(document.documentElement.dataset.theme).toBe("dark");
    _resetPrefsForTests();
    expect(getPrefs()).toEqual({ theme: "dark", notify: false });
  });

  it("settings show the core, stop it when asked twice, and start it only when asked", async () => {
    await act(async () => openSettings());
    const s = t.settings;
    await until(() => !!box.textContent?.includes(s.formatFor((3 * 60 + 12) * 60_000)));
    expect(box.textContent).toContain(".quattro-forum");
    expect(box.textContent).toContain(s.people(store.getWorkingCount()));

    await click(s.stop);
    expect(store.getConnection().state).toBe("live");
    await click(s.stop);
    await until(() => store.getConnection().state === "stopped");
    // (longer than it would take to connect again)
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(store.getConnection().state).toBe("stopped");
    expect(box.textContent).toContain(s.stopped);

    // what is said meanwhile waits
    const post = connection.createPost(1, "while it is stopped");
    expect(sent).toHaveLength(0);
    await click(s.start);
    await until(() => store.getConnection().state === "live");
    expect(await post).not.toBeNull();
    await until(() => !!button(s.stop));
  });

  it("settings walk through WeChat connect, code error, on/off switch, waits notice, disconnect confirm, and expired state", async () => {
    // 1. Default fake core starts in `none` and steps through starting -> scan -> confirm -> code (pace=5ms, polled at 1s).
    await act(async () => openSettings());
    const w = t.wechat;
    await until(() => !!box.textContent?.includes(w.connectLabel));

    // Clicking connect enters `starting`, then 1s poll sees `code` (since pace=5ms advances through scan & confirm quickly).
    await click(w.connect);
    await until(() => !!box.textContent?.includes(w.starting));
    await until(() => !!document.querySelector(`input[aria-label="${w.codeInput}"]`));

    // Code "0" fails and returns to `none` with the core's error message shown.
    await type(w.codeInput, "0");
    await click(w.submitCode);
    await until(() => !!box.textContent?.includes("the QR code expired"));
    expect(box.textContent).toContain(w.connectLabel);

    // Reconnect and enter a valid code -> `on` with waits=2 reminder & usage hint.
    await click(w.connect);
    await until(() => !!document.querySelector(`input[aria-label="${w.codeInput}"]`));
    await type(w.codeInput, "4242");
    await click(w.submitCode);
    await until(() => !!box.textContent?.includes(w.enabled));
    expect(box.textContent).toContain(w.usage);
    expect(box.textContent).toContain(w.waits(2));

    // Toggle switch off -> `off` (waits notice disappears); toggle back on -> `on` with waits=2.
    const wechatSwitch = box.querySelector<HTMLInputElement>(`input[role="switch"][aria-label="${w.enabled}"]`)!;
    expect(wechatSwitch.checked).toBe(true);
    await act(async () => wechatSwitch.click());
    await until(() => !wechatSwitch.checked);
    expect(box.textContent).not.toContain(w.waits(2));

    await act(async () => wechatSwitch.click());
    await until(() => wechatSwitch.checked);
    expect(box.textContent).toContain(w.waits(2));

    // Disconnect asks once in a confirmation dialog before disconnecting.
    await click(w.disconnect);
    expect(document.querySelector(".dialog")?.textContent).toContain(w.disconnectTitle);
    expect(box.textContent).toContain(w.enabled);
    await click(w.disconnect);
    await until(() => !document.querySelector(".dialog"));
    await until(() => !!box.textContent?.includes(w.connectLabel));
  });

  it("shows QR code in scan state, expired reconnect, localized RefusedError, no flash before load, and both zh/en texts", async () => {
    const zh = getText("zh");
    const en = getText("en");
    expect(zh.wechat.title).toBe("微信");
    expect(en.wechat.title).toBe("WeChat");
    expect(zh.wechat.oldQuattroNote).toContain("原来的 Quattro");
    expect(en.wechat.oldQuattroNote).toContain("old Quattro");
    expect(zh.wechat.waits(2)).toContain("2");
    expect(en.wechat.waits(1)).toContain("1 message");
    expect(en.wechat.waits(2)).toContain("2 messages");

    // Mount against a dedicated fake core starting in `scan` (with QR SVG) and verify no connect flash, img src, then `expired`, then refused error.
    const scanCore = await serve({ fixture: "post", pace: 5000, wechat: { state: "scan" } });
    const expiredCore = await serve({ fixture: "post", pace: 5000, wechat: { state: "expired" } });
    try {
      const scanStore = new Store();
      let releaseGetWeChat: (() => void) | null = null;
      const scanConn = new Connection(scanStore, {
        resolveTarget: async () => ({ url: scanCore.url, token: scanCore.token }),
        storageKey: null,
        fetch: async (url, init) => {
          if (String(url).endsWith("/wechat") && (!init?.method || init.method === "GET")) {
            await new Promise<void>((ok) => {
              releaseGetWeChat = ok;
            });
          }
          return fetch(url, init);
        },
      });
      await act(async () => openSettings());
      await act(async () =>
        root.render(<App runtime={{ store: scanStore, connection: scanConn, pickFolder: async () => null }} />),
      );
      await until(() => releaseGetWeChat !== null);
      // Before GET /wechat resolves, the connect button is not flashed.
      expect(box.textContent).not.toContain(t.wechat.connectLabel);
      releaseGetWeChat!();

      await until(() => !!box.querySelector("img.qr"));
      const qrImg = box.querySelector<HTMLImageElement>("img.qr")!;
      expect(qrImg.src).toContain("data:image/svg+xml");
      expect(box.textContent).toContain(t.wechat.scan);

      // Cancel returns to `none` with the old-Quattro note visible above the connect button.
      await click(t.wechat.cancel);
      await until(() => !!box.textContent?.includes(t.wechat.connectLabel));
      expect(box.textContent).toContain(t.wechat.oldQuattroNote);

      // Expired state shows reconnect button, and RefusedError uses localized `whyNot` (not raw English message).
      const expStore = new Store();
      let refuseNext = false;
      const expConn = new Connection(expStore, {
        resolveTarget: async () => ({ url: expiredCore.url, token: expiredCore.token }),
        storageKey: null,
        fetch: async (url, init) => {
          if (refuseNext && String(url).endsWith("/wechat") && init?.method === "POST") {
            refuseNext = false;
            return new Response(JSON.stringify({ code: "conflict", message: "no code is wanted now" }), {
              status: 409,
              headers: { "content-type": "application/json" },
            });
          }
          return fetch(url, init);
        },
      });
      await act(async () =>
        root.render(<App runtime={{ store: expStore, connection: expConn, pickFolder: async () => null }} />),
      );
      await until(() => !!box.textContent?.includes(t.wechat.expired));
      expect(button(t.wechat.reconnect)).toBeTruthy();

      refuseNext = true;
      await click(t.wechat.reconnect);
      await until(() => !!box.textContent?.includes(t.refusal.conflict));
      expect(box.textContent).not.toContain("no code is wanted now");

      // Next click succeeds and transitions into `starting`.
      await click(t.wechat.reconnect);
      await until(() => !!box.textContent?.includes(t.wechat.starting));
    } finally {
      await scanCore.close();
      await expiredCore.close();
    }
  });
});
