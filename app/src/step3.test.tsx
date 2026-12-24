// Tests for Step 3 rules: desktop notification state transitions, `seen` / latched `seen_at`
// semantics, and attachment paste/drop handling.
import { type Id, type Ms, type Post, type PostState } from "@quattro/contract";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Connection } from "./connection.ts";
import { type Runtime, RuntimeProvider, useAttachments, useAway, useOpenedSeenAt } from "./hooks.tsx";
import {
  defaultIsFocused,
  formatPostNotification,
  type NotificationPayload,
  startPostNotifications,
} from "./notify.ts";
import { Store } from "./store.ts";
import { getText } from "./text.ts";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makePost(overrides: Partial<Post> & { id: Id; n: number; state: PostState }): Post {
  return {
    rev: 1,
    key: `k-${overrides.id}`,
    project: 1,
    title: `Post ${overrides.n}`,
    section: null,
    body: "body",
    author: null,
    moderator: 1,
    origin: null,
    joined: null,
    newer: null,
    error: null,
    result: null,
    todo: null,
    last: null,
    news: false,
    fresh: 0,
    seen_at: 1000,
    retry_at: null,
    waits_for: null,
    working: [],
    working_on: {},
    work: [],
    created_at: 500,
    active_at: 1000,
    done_at: null,
    ...overrides,
  };
}

function syncPosts(store: Store, posts: Post[], reset = false, rev = 1, projectMissing = false) {
  store.applySync({
    db: "db1",
    rev,
    reset,
    post: null,
    rows: {
      project: reset ? [{ id: 1, rev: 1, name: "Quattro", path: "C:/q", missing: projectMissing, sections: [] }] : [],
      member: [],
      post: posts,
      comment: [],
      work: [],
      question: [],
      session: [],
    },
  });
}

describe("desktop notifications", () => {
  it("lets the native window decide focus when a hidden webview still reports focus", () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      expect(defaultIsFocused()).toBe(false);
      expect(focus).not.toHaveBeenCalled();
    } finally {
      focus.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("cuts a long text between characters, so that it can still be delivered", () => {
    const post = makePost({ id: 1, n: 1, state: "done", result: "x".repeat(239) + "😀😀" });
    expect(formatPostNotification(post, undefined, getText("zh")).body).toBe("x".repeat(239) + "😀");
  });

  it("never notifies for pre-existing states, fires once per transition when unfocused, and respects focus + toggle", () => {
    const store = new Store();
    let focused = false;
    let enabled = true;
    const delivered: NotificationPayload[] = [];

    const stop = startPostNotifications(store, {
      isFocused: () => focused,
      isEnabled: () => enabled,
      getText: () => getText("zh"),
      deliver: (p) => {
        delivered.push(p);
      },
    });

    // Initial sync with already-asking and already-done posts -> ZERO notifications.
    syncPosts(
      store,
      [
        makePost({ id: 1, n: 10, state: "asking", last: { by: 2, text: "选 A 还是 B？" } }),
        makePost({ id: 2, n: 11, state: "doing" }),
        makePost({ id: 3, n: 12, state: "done", result: "早已解决" }),
      ],
      true,
      1,
    );
    expect(delivered).toHaveLength(0);

    // Post #11 turns asking while unfocused -> 1 notification.
    syncPosts(
      store,
      [makePost({ id: 2, n: 11, rev: 2, state: "asking", last: { by: 2, text: "要加按钮吗？" } })],
      false,
      2,
    );
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({
      project: 1,
      postN: 11,
      body: "要加按钮吗？",
    });

    // Updating post #11 while STILL asking -> NO duplicate notification.
    syncPosts(
      store,
      [makePost({ id: 2, n: 11, rev: 3, state: "asking", last: { by: 2, text: "要加按钮吗？" } })],
      false,
      3,
    );
    expect(delivered).toHaveLength(1);

    // Post #11 turns doing -> halted -> done while unfocused -> 1 for halted, 1 for done.
    syncPosts(store, [makePost({ id: 2, n: 11, rev: 4, state: "doing" })], false, 4);
    expect(delivered).toHaveLength(1);
    syncPosts(store, [makePost({ id: 2, n: 11, rev: 5, state: "halted" })], false, 5);
    expect(delivered).toHaveLength(2);
    expect(delivered[1].body).toBe("已停下");

    syncPosts(store, [makePost({ id: 2, n: 11, rev: 6, state: "done", result: "改好了" })], false, 6);
    expect(delivered).toHaveLength(3);
    expect(delivered[2].body).toBe("改好了");

    // Focused window -> NO notification.
    focused = true;
    syncPosts(store, [makePost({ id: 4, n: 13, rev: 7, state: "done", result: "窗口有焦点" })], false, 7);
    expect(delivered).toHaveLength(3);

    // Disabled preference -> NO notification even when unfocused.
    focused = false;
    enabled = false;
    syncPosts(store, [makePost({ id: 5, n: 14, rev: 8, state: "asking" })], false, 8);
    expect(delivered).toHaveLength(3);

    // Halting while project folder is missing says so directly.
    enabled = true;
    store.applySync({
      db: "db1",
      rev: 9,
      reset: false,
      post: null,
      rows: {
        project: [{ id: 1, rev: 9, name: "Quattro", path: "C:/q", missing: true, sections: [] }],
        member: [],
        post: [makePost({ id: 6, n: 15, rev: 9, state: "halted" })],
        comment: [],
        work: [],
        question: [],
        session: [],
      },
    });
    expect(delivered).toHaveLength(4);
    expect(delivered[3].body).toBe("文件夹不见了");

    stop();
  });
});

describe("useOpenedSeenAt", () => {
  const roots: Array<{ unmount: () => void; host: HTMLElement }> = [];
  afterEach(() => {
    while (roots.length) {
      const r = roots.pop()!;
      act(() => r.unmount());
      r.host.remove();
    }
    vi.restoreAllMocks();
  });

  function mountSeen(runtime: Runtime, initialPostId: Id | null) {
    let seenAtValue: Ms | null | undefined;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push({ unmount: () => root.unmount(), host });

    function Probe({ postId }: { postId: Id | null }) {
      const v = useOpenedSeenAt(postId);
      useEffect(() => {
        seenAtValue = v;
      });
      return null;
    }

    const render = (postId: Id | null) =>
      act(() => {
        root.render(
          <RuntimeProvider runtime={runtime}>
            <Probe postId={postId} />
          </RuntimeProvider>,
        );
      });

    render(initialPostId);
    return { render, get: () => seenAtValue };
  }

  it("sends seen on open + focus + news while keeping opened seen_at latched until leaving", () => {
    const store = new Store();
    store.setConnection({ state: "live" });
    syncPosts(
      store,
      [
        makePost({ id: 1, n: 1, rev: 1, state: "doing", seen_at: 2000, news: true }),
        makePost({ id: 2, n: 2, rev: 1, state: "doing", seen_at: 5000, news: false }),
      ],
      true,
      1,
    );

    const conn = new Connection(store, {
      resolveTarget: async () => ({ url: "http://127.0.0.1:1", token: "t" }),
      storageKey: null,
    });
    const seenSpy = vi.spyOn(conn, "seen").mockResolvedValue();

    let focused = false;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });

    const runtime: Runtime = { store, connection: conn, pickFolder: async () => null };
    const probe = mountSeen(runtime, 1);

    // Opened unfocused: seen_at is latched at 2000, but seen is NOT sent yet.
    expect(probe.get()).toBe(2000);
    expect(seenSpy).toHaveBeenCalledTimes(0);

    // Window gains focus -> sends seen once.
    focused = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(seenSpy).toHaveBeenCalledTimes(1);
    expect(seenSpy).toHaveBeenLastCalledWith(1);

    // Server updates seen_at to 9000 and clears news -> latched openedSeenAt STAYS 2000.
    act(() => {
      syncPosts(store, [makePost({ id: 1, n: 1, rev: 2, state: "doing", seen_at: 9000, news: false })], false, 2);
    });
    expect(probe.get()).toBe(2000);
    expect(seenSpy).toHaveBeenCalledTimes(1);

    // While still on post 1 with focus, news turns true -> sends seen again, latched seen_at STILL 2000.
    act(() => {
      syncPosts(store, [makePost({ id: 1, n: 1, rev: 3, state: "doing", seen_at: 9000, news: true })], false, 3);
    });
    expect(probe.get()).toBe(2000);
    expect(seenSpy).toHaveBeenCalledTimes(2);

    // Leaving post 1 for post 2 latches post 2's seen_at (5000) and sends seen(2).
    probe.render(2);
    expect(probe.get()).toBe(5000);
    expect(seenSpy).toHaveBeenCalledTimes(3);
    expect(seenSpy).toHaveBeenLastCalledWith(2);

    // Something came on post 2 that is no `news`: the boss saw it, so leaving says so.
    act(() => {
      syncPosts(store, [makePost({ id: 2, n: 2, rev: 5, state: "doing", seen_at: 5000 })], false, 5);
    });
    expect(seenSpy).toHaveBeenCalledTimes(3);
    probe.render(null);
    expect(seenSpy).toHaveBeenCalledTimes(4);
    expect(seenSpy).toHaveBeenLastCalledWith(2);
  });
});

describe("a window hidden and shown again", () => {
  it("opens its post anew when something came meanwhile, and only then", () => {
    const store = new Store();
    store.setConnection({ state: "live" });
    const sync = (rev: number, row: Partial<Post>) =>
      syncPosts(store, [makePost({ id: 1, n: 1, rev, state: "doing", ...row })], rev === 1, rev);
    sync(1, { seen_at: 2000, news: true });
    const conn = new Connection(store, {
      resolveTarget: async () => ({ url: "http://127.0.0.1:1", token: "t" }),
      storageKey: null,
    });
    const seen = vi.spyOn(conn, "seen").mockResolvedValue();
    let visible = true;
    let focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => visible && focused);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (visible ? "visible" : "hidden"),
    });
    const show = (on: boolean) =>
      act(() => {
        visible = on;
        document.dispatchEvent(new Event("visibilitychange"));
      });

    const focus = (on: boolean) =>
      act(() => {
        focused = on;
        window.dispatchEvent(new Event(on ? "focus" : "blur"));
      });

    let away: ReturnType<typeof useAway> | undefined;
    function Probe() {
      const v = useAway(1, useOpenedSeenAt(1));
      useEffect(() => {
        away = v;
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() =>
      root.render(
        <RuntimeProvider runtime={{ store, connection: conn, pickFolder: async () => null }}>
          <Probe />
        </RuntimeProvider>,
      ),
    );
    act(() => sync(2, { seen_at: 3000 }));
    expect(away).toEqual({ from: 2000, to: 3000 });

    show(false);
    show(true);
    expect(away).toEqual({ from: 2000, to: 3000 });

    show(false);
    seen.mockClear();
    act(() => sync(3, { seen_at: 3000, news: true }));
    expect(seen).not.toHaveBeenCalled();
    show(true);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(away).toEqual({ from: 3000, to: null });
    act(() => sync(4, { seen_at: 9000 }));
    expect(away).toEqual({ from: 3000, to: 9000 });

    // Hidden for long, and focus comes after the window is shown: told once.
    const start = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    show(false);
    act(() => sync(5, { seen_at: 9000, news: true }));
    seen.mockClear();
    now.mockReturnValue(start + 11 * 60_000);
    focused = false;
    show(true);
    expect(away).toEqual({ from: 9000, to: null });
    const told = away;
    focus(true);
    expect(away).toBe(told);
    expect(seen).toHaveBeenCalledTimes(1);
    act(() => sync(6, { seen_at: 20000 }));
    expect(away).toEqual({ from: 9000, to: 20000 });
    focus(true);
    expect(away).toEqual({ from: 9000, to: 20000 });

    // Never hidden, only without focus: told after ten minutes, not after one.
    focus(false);
    act(() => sync(7, { seen_at: 20000, news: true }));
    now.mockReturnValue(start + 12 * 60_000);
    focus(true);
    expect(away).toEqual({ from: 9000, to: 20000 });
    act(() => sync(8, { seen_at: 30000 }));
    focus(false);
    act(() => sync(9, { seen_at: 30000, news: true }));
    now.mockReturnValue(start + 23 * 60_000);
    focus(true);
    expect(away).toEqual({ from: 30000, to: null });

    act(() => root.unmount());
    vi.restoreAllMocks();
  });
});

describe("useAttachments", () => {
  const roots: Array<{ unmount: () => void; host: HTMLElement }> = [];
  afterEach(() => {
    while (roots.length) {
      const r = roots.pop()!;
      act(() => r.unmount());
      r.host.remove();
    }
    vi.restoreAllMocks();
  });

  it("uploads dropped files via POST /file, keeps uploaded intact until clear()", async () => {
    const store = new Store();
    const conn = new Connection(store, {
      resolveTarget: async () => ({ url: "http://127.0.0.1:1", token: "t" }),
      storageKey: null,
    });
    const uploadSpy = vi.spyOn(conn, "uploadFile").mockResolvedValue({ id: 9, name: "shot.png", size: 4 });
    const inserted: string[] = [];
    let api!: ReturnType<typeof useAttachments>;

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push({ unmount: () => root.unmount(), host });

    function Probe() {
      api = useAttachments((t) => inserted.push(t));
      return null;
    }

    const runtime: Runtime = { store, connection: conn, pickFolder: async () => null };
    act(() => {
      root.render(
        <RuntimeProvider runtime={runtime}>
          <Probe />
        </RuntimeProvider>,
      );
    });

    const file = new File(["abcd"], "shot.png", { type: "image/png" });
    await act(async () => {
      api.onFiles([file], "drop");
      await Promise.resolve();
    });

    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(api.files).toHaveLength(1);
    expect(api.hasFiles).toBe(true);
    expect(api.uploaded).toEqual([{ id: 9, name: "shot.png" }]);

    // Reading `uploaded` does not clear staged attachments (so a refused send keeps them intact).
    expect(api.files).toHaveLength(1);

    act(() => {
      api.clear();
    });
    expect(api.uploaded).toEqual([]);
    expect(api.files).toHaveLength(0);
    expect(inserted).toEqual([]);
  });

  it("inserts paths without uploading when pasting files copied in the file manager", async () => {
    const store = new Store();
    const conn = new Connection(store, {
      resolveTarget: async () => ({ url: "http://127.0.0.1:1", token: "t" }),
      storageKey: null,
    });
    const uploadSpy = vi.spyOn(conn, "uploadFile").mockResolvedValue({ id: 10, name: "clip.png", size: 4 });
    const inserted: string[] = [];
    let api!: ReturnType<typeof useAttachments>;
    let clipboardPaths: string[] = ["C:\\my docs\\spec.pdf", "C:\\repo\\src"];

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push({ unmount: () => root.unmount(), host });

    function Probe() {
      api = useAttachments(
        (t) => inserted.push(t),
        async () => clipboardPaths,
      );
      return null;
    }

    const runtime: Runtime = { store, connection: conn, pickFolder: async () => null };
    act(() => {
      root.render(
        <RuntimeProvider runtime={runtime}>
          <Probe />
        </RuntimeProvider>,
      );
    });

    // Pasting files copied in Explorer/Finder inserts their paths and never uploads.
    const copied = new File(["bytes"], "spec.pdf", { type: "application/pdf" });
    await act(async () => {
      api.onFiles([copied], "paste");
      await Promise.resolve();
    });
    expect(uploadSpy).toHaveBeenCalledTimes(0);
    expect(inserted).toEqual(['"C:\\my docs\\spec.pdf" C:\\repo\\src']);

    // Pasting a screenshot (no clipboard file paths) uploads via POST /file.
    clipboardPaths = [];
    const shot = new File(["png"], "clip.png", { type: "image/png" });
    await act(async () => {
      api.onFiles([shot], "paste");
      await Promise.resolve();
    });
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(api.hasFiles).toBe(true);
  });
});
