// @vitest-environment happy-dom
import type { Sync } from "@quattro/contract";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import postFixture from "../../../contract/fixtures/post.json";
import { type ChangedFile, type FilePatch } from "../changes.ts";
import { Connection } from "../connection.ts";
import { getText, RuntimeProvider, Store } from "../hooks.tsx";
import { _resetRouteForTests } from "../route.ts";
import { Post } from "./Post.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

interface MockChangesData {
  gone?: boolean;
  offline?: boolean;
  total?: number;
  files: ChangedFile[];
  patches?: Record<string, FilePatch>;
  images?: Record<string, { old?: string | null; new?: string | null }>;
}

function createChangesHarness(byTarget: Record<string, MockChangesData>, mutateSync?: (sync: Sync) => void) {
  const store = new Store();
  const syncData = structuredClone(postFixture) as unknown as Sync;
  mutateSync?.(syncData);
  store.applySync(syncData);
  store.setConnection({ state: "live", showReconnecting: false, bootError: null });

  const requested: string[] = [];
  const authHeaders: Array<string | null> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(urlStr, "http://127.0.0.1:47700");
    const auth = new Headers(init?.headers).get("Authorization");
    requested.push(`${parsed.pathname}${parsed.search}`);
    authHeaders.push(auth);

    const post = parsed.searchParams.get("post");
    const work = parsed.searchParams.get("work");
    const key = post ? `post:${post}` : work ? `work:${work}` : "";
    const entry = byTarget[key];

    if (!entry) {
      return new Response(JSON.stringify({ code: "not_found", message: "missing" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    if (entry.offline) throw new TypeError("Failed to fetch");
    if (entry.gone) {
      return new Response(JSON.stringify({ code: "gone", message: "gone" }), {
        status: 410,
        headers: { "content-type": "application/json" },
      });
    }

    if (parsed.pathname === "/changes") {
      return new Response(JSON.stringify({ files: entry.files, total: entry.total ?? entry.files.length }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (parsed.pathname === "/changes/file") {
      const filePath = parsed.searchParams.get("path") ?? "";
      const patch = entry.patches?.[filePath] ?? { patch: "", cut: false };
      return new Response(JSON.stringify(patch), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (parsed.pathname === "/changes/image") {
      const filePath = parsed.searchParams.get("path") ?? "";
      const side = parsed.searchParams.get("side") as "old" | "new";
      const data = entry.images?.[filePath]?.[side];
      if (!data) {
        return new Response(JSON.stringify({ code: "not_found", message: "no side" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(data, { status: 200, headers: { "content-type": "image/svg+xml" } });
    }
    return new Response(JSON.stringify({ rev: 999, id: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const connection = new Connection(store, {
    resolveTarget: async () => ({ url: "http://127.0.0.1:47700", token: "tok-123" }),
    fetch: mockFetch,
    storage: null,
  });
  (connection as unknown as { target: { url: string; token: string } }).target = {
    url: "http://127.0.0.1:47700",
    token: "tok-123",
  };

  return { store, connection, requested, authHeaders };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  _resetRouteForTests({ page: "post", project: 1, postN: 112, comment: null });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("Post changes viewer", () => {
  it("opens post changes from the right column, switches files and unified/split modes, and closes on Escape", async () => {
    const t = getText();
    const { store, connection, requested, authHeaders } = createChangesHarness({
      "post:1": {
        files: [
          { path: "crates/daemon/src/bridge.rs", kind: "added", added: 3, removed: 0, type: "text" },
          { path: "docs/wechat.md", kind: "changed", added: 1, removed: 1, type: "text" },
        ],
        patches: {
          "crates/daemon/src/bridge.rs": {
            patch: "@@ -0,0 +1,2 @@\n+pub fn push() {}\n+pub fn reconnect() {}\n",
            cut: false,
          },
          "docs/wechat.md": {
            patch: "@@ -4,3 +4,3 @@\n # WeChat\n-old line\n+new line\n end\n",
            cut: false,
          },
        },
      },
    });

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const sideBtn = host.querySelector<HTMLButtonElement>("[data-post] aside button.change")!;
    expect(sideBtn).not.toBeNull();
    await act(async () => sideBtn.click());

    await waitFor(() => document.querySelector(".changes-sheet .diff-lines") !== null);
    expect(document.querySelector(".changes-sheet")?.textContent).toContain("pub fn push()");
    expect(authHeaders.every((h) => h === "Bearer tok-123")).toBe(true);

    // Switch to second file
    const fileButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".change-file"));
    expect(fileButtons).toHaveLength(2);
    await act(async () => fileButtons[1].click());
    await waitFor(() => document.querySelector(".changes-sheet")?.textContent?.includes("new line") ?? false);

    // Switch to split view via Choice radio
    const splitRadio = Array.from(document.querySelectorAll<HTMLInputElement>(".changes-sheet .choice input"))[1];
    await act(async () => splitRadio.click());
    expect(document.querySelector('.diff-lines[data-layout="split"]')).not.toBeNull();
    expect(document.querySelectorAll(".diff-split-row").length).toBeGreaterThan(0);

    // Clicking back to the first file hits cache (no second /changes/file request for bridge.rs)
    const bridgeCountBefore = requested.filter((u) => u.includes("bridge.rs")).length;
    await act(async () => fileButtons[0].click());
    expect(document.querySelector(".changes-sheet")?.textContent).toContain("pub fn push()");
    expect(requested.filter((u) => u.includes("bridge.rs")).length).toBe(bridgeCountBefore);

    // Escape closes the sheet
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(document.querySelector(".changes-sheet")).toBeNull();
    expect(t.changes.title).toBeTruthy();
  });

  it("opens a single piece's changes without toggling the piece fold state, for both merged and in-progress works", async () => {
    const { store, connection, requested } = createChangesHarness({
      "work:1": {
        files: [{ path: "crates/daemon/src/bridge.rs", kind: "changed", added: 1, removed: 1, type: "text" }],
        patches: { "crates/daemon/src/bridge.rs": { patch: "@@ -1,1 +1,1 @@\n-a\n+b\n", cut: false } },
      },
      "work:7": {
        files: [{ path: "crates/daemon/src/names.rs", kind: "added", added: 1, removed: 0, type: "text" }],
        patches: { "crates/daemon/src/names.rs": { patch: "@@ -0,0 +1,1 @@\n+fn next_id() {}\n", cut: false } },
      },
    });

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    // Work #1 (done/merged) starts folded; clicking its Change button opens work:1 without unfolding Work #1
    const works = Array.from(host.querySelectorAll<HTMLElement>(".work"));
    expect(works[0].getAttribute("data-open")).toBe("false");
    const work1Change = works[0].querySelector<HTMLButtonElement>(".work-bar > button.change")!;
    await act(async () => work1Change.click());

    await waitFor(() => document.querySelector(".changes-sheet .diff-lines") !== null);
    expect(works[0].getAttribute("data-open")).toBe("false");
    expect(requested.some((u) => u === "/changes?work=1")).toBe(true);
    expect(document.querySelector(".changes-sheet h3")?.textContent).toBe("Mac 的消息推到微信");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });

    // Work #7 (doing/in progress, index 3) opens work:7
    const work7Change = works[3].querySelector<HTMLButtonElement>(".work-bar > button.change")!;
    await act(async () => work7Change.click());
    await waitFor(() => document.querySelector(".changes-sheet")?.textContent?.includes("fn next_id()") ?? false);
    expect(requested.some((u) => u === "/changes?work=7")).toBe(true);
  });

  it("handles image files (revoking object URLs), binary files, huge diffs with cut, 2000+ file lists, and gone refusals", async () => {
    const t = getText();
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const u = `blob:mock-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => {
      revokedUrls.push(u);
    });

    const manyFiles: ChangedFile[] = [
      { path: "assets/logo.svg", kind: "changed", added: 0, removed: 0, type: "image" },
      { path: "assets/font.woff2", kind: "added", added: 0, removed: 0, type: "binary" },
      { path: "src/huge.ts", kind: "changed", added: 900, removed: 0, type: "text" },
      ...Array.from({ length: 247 }, (_, i) => ({
        path: `src/gen/file-${i + 1}.ts`,
        kind: "added" as const,
        added: 1,
        removed: 0,
        type: "text" as const,
      })),
    ];
    const hugeLines = ["@@ -0,0 +1,900 @@", ...Array.from({ length: 900 }, (_, i) => `+const v${i} = ${i};`)].join(
      "\n",
    );

    const { store, connection, requested } = createChangesHarness({
      "post:1": {
        files: manyFiles,
        total: 3400,
        patches: { "src/huge.ts": { patch: hugeLines, cut: true } },
        images: { "assets/logo.svg": { old: "<svg/>", new: "<svg/>" } },
      },
      "work:1": { gone: true, files: [] },
    });

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    // Open post changes (starts on image file assets/logo.svg)
    await act(async () => host.querySelector<HTMLButtonElement>("[data-post] aside button.change")!.click());
    await waitFor(() => document.querySelectorAll(".image-diff img").length === 2);
    expect(createdUrls).toHaveLength(2);
    // Capped at 200 initially out of 250, with truncated list notice for total=3400
    expect(document.querySelectorAll(".change-file").length).toBe(200);
    expect(document.querySelector(".changes-list-footer")?.textContent).toContain(t.changes.truncatedList(250, 3400));

    // Switch to binary file -> revokes old image URLs and does NOT request /changes/file
    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>(".change-file"));
    await act(async () => rows[1].click());
    expect(revokedUrls).toEqual(createdUrls);
    expect(document.querySelector(".change-detail-body")?.textContent).toContain(t.changes.binary);
    expect(requested.some((u) => u.includes("font.woff2"))).toBe(false);

    // Filter to huge.ts -> opens capped diff (400 rows) + cut notice
    const filterInput = document.querySelector<HTMLInputElement>(".changes-filter input")!;
    await act(async () => setInputValue(filterInput, "huge"));
    const filteredRows = Array.from(document.querySelectorAll<HTMLButtonElement>(".change-file"));
    expect(filteredRows).toHaveLength(1);
    await act(async () => filteredRows[0].click());

    await waitFor(() => document.querySelector(".changes-sheet .diff-lines") !== null);
    // 1 hunk header + 399 diff lines = 400 rows initially
    expect(document.querySelectorAll(".changes-sheet .diff-line").length).toBe(399);
    expect(document.querySelector(".changes-sheet")?.textContent).toContain(t.changes.cut);

    // Click show more rows
    const moreBtn = document.querySelector<HTMLButtonElement>(".diff-more .button")!;
    await act(async () => moreBtn.click());
    expect(document.querySelectorAll(".changes-sheet .diff-line").length).toBe(900);

    // Close and test `gone` refusal on work:1
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    const work1Change = host.querySelector<HTMLButtonElement>(".work .work-bar > button.change")!;
    await act(async () => work1Change.click());
    await waitFor(() => document.querySelector(".changes-sheet")?.textContent?.includes(t.refusal.gone) ?? false);
  });

  it("shows sidebar Changes entry for direct moderator commits even when a post has no pieces of work", async () => {
    const { store, connection } = createChangesHarness(
      {
        "post:7": {
          files: [{ path: "README.md", kind: "changed", added: 2, removed: 0, type: "text" }],
          patches: { "README.md": { patch: "@@ -1,1 +1,3 @@\n # Title\n+line 1\n+line 2\n", cut: false } },
        },
      },
      (sync) => {
        sync.rows.session.push({
          id: 99,
          rev: 100,
          post: 7,
          member: 13,
          state: "resting",
          work: null,
          error: null,
          tokens: { input: 10, cached: 0, output: 5 },
          changed: [{ path: "README.md", at: 1798011000000 }],
        });
      },
    );

    _resetRouteForTests({ page: "post", project: 1, postN: 110, comment: null });
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={110} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const t = getText();
    const sideBtn = host.querySelector<HTMLButtonElement>("[data-post] aside button.change")!;
    expect(sideBtn).not.toBeNull();
    expect(sideBtn.textContent).toContain(t.work.files(1));
    await act(async () => sideBtn.click());
    await waitFor(() => document.querySelector(".changes-sheet")?.textContent?.includes("line 1") ?? false);
  });

  it("shows what the moderator of a post without pieces has not committed yet, while it is at it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const data: MockChangesData = { files: [] };
      const session = {
        id: 99,
        rev: 100,
        post: 7,
        member: 13,
        state: "working" as const,
        work: null,
        error: null,
        tokens: { input: 10, cached: 0, output: 5 },
        changed: [],
      };
      const { store, connection, requested } = createChangesHarness({ "post:7": data }, (sync) => {
        sync.rows.post.find((p) => p.id === 7)!.state = "doing";
        sync.rows.session.push(session);
      });
      _resetRouteForTests({ page: "post", project: 1, postN: 110, comment: null });
      await act(async () => {
        root.render(
          <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
            <Post projectId={1} postN={110} commentId={null} />
          </RuntimeProvider>,
        );
      });
      const entry = () => host.querySelector<HTMLButtonElement>("[data-post] aside button.change");
      const asked = () => requested.filter((r) => r === "/changes?post=7").length;
      expect(asked()).toBe(1);
      expect(entry()).toBeNull();

      data.files = [{ path: "README.md", kind: "changed", added: 2, removed: 0, type: "text" }];
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(entry()?.textContent).toContain(getText().work.files(1));

      // once it rests, the core is asked one last time
      const { rows, ...rest } = structuredClone(postFixture) as unknown as Sync;
      const none = Object.fromEntries(Object.keys(rows).map((k) => [k, []])) as unknown as Sync["rows"];
      await act(async () =>
        store.applySync({
          ...rest,
          reset: false,
          rows: { ...none, session: [{ ...session, rev: 101, state: "resting" }] },
        }),
      );
      const last = asked();
      await act(async () => vi.advanceTimersByTimeAsync(20_000));
      expect(asked()).toBe(last);
      expect(entry()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the file that is read while the piece changes, and what is there when the core cannot be reached", async () => {
    const t = getText();
    const file = (path: string): ChangedFile => ({ path, kind: "changed", added: 1, removed: 1, type: "text" });
    const patch = (line: string) => ({ patch: `@@ -1,1 +1,1 @@\n-old\n+${line}\n`, cut: false });
    const data: MockChangesData = { files: [file("b.ts")], patches: { "b.ts": patch("first") } };
    const { store, connection } = createChangesHarness({ "work:7": data });
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });
    const work7 = host.querySelectorAll<HTMLElement>(".work")[3];
    await act(async () => work7.querySelector<HTMLButtonElement>(".work-bar > button.change")!.click());
    const sheet = () => document.querySelector(".changes-sheet")?.textContent ?? "";
    await waitFor(() => sheet().includes("first"));

    // A turn that leaves the counts as they were, with a file that comes in before this one
    data.files = [file("a.ts"), file("b.ts")];
    data.patches = { "a.ts": patch("other"), "b.ts": patch("second") };
    const sync = structuredClone(postFixture) as unknown as Sync;
    const row = sync.rows.work.find((w) => w.id === 7)!;
    await act(async () => {
      store.applySync({
        ...sync,
        rev: sync.rev + 1,
        reset: false,
        rows: {
          project: [],
          member: [],
          post: [],
          comment: [],
          work: [{ ...row, rev: sync.rev + 1 }],
          question: [],
          session: [],
        },
      });
    });
    await waitFor(() => sheet().includes("second"));
    expect(document.querySelector(".change-detail-head code")?.textContent).toBe("b.ts");

    data.offline = true;
    await act(async () => document.querySelector<HTMLButtonElement>(".changes-tools button")!.click());
    await waitFor(() => sheet().includes(t.changes.loadFailed));
    expect(sheet()).toContain("second");
    expect(sheet()).not.toContain(t.unreachable);
  });

  it("provides complete Chinese and English strings for changes UI", () => {
    const zh = getText("zh");
    const en = getText("en");
    expect(zh.changes.title).toBe("改动");
    expect(en.changes.title).toBe("Changes");
    expect(zh.changes.gone).not.toBe(en.changes.gone);
    expect(zh.changes.truncatedList(2000, 3400)).toContain("3400");
    expect(en.changes.truncatedList(2000, 3400)).toContain("3400");
  });

  it("shows one deduplicated file count in the sidebar and changes dialog when two pieces change the same file", async () => {
    const t = getText();
    // Fixture post #112 has crates/daemon/src/remote.rs in 3 pieces (4 + 2 + 3 = 9 raw, 7 unique)
    // plus moderator direct commit README.md -> 8 unique files total.
    const eightFiles: ChangedFile[] = [
      { path: "crates/daemon/src/bridge.rs", kind: "added", added: 42, removed: 0, type: "text" },
      { path: "crates/daemon/src/remote.rs", kind: "changed", added: 80, removed: 12, type: "text" },
      { path: "crates/daemon/src/wechat.rs", kind: "changed", added: 42, removed: 6, type: "text" },
      { path: "docs/wechat.md", kind: "changed", added: 42, removed: 6, type: "text" },
      { path: "apps/gui/src/features/remote/RemoteList.tsx", kind: "changed", added: 31, removed: 4, type: "text" },
      { path: "crates/daemon/src/names.rs", kind: "added", added: 19, removed: 0, type: "text" },
      { path: "apps/gui/src/features/settings/Computers.tsx", kind: "changed", added: 19, removed: 4, type: "text" },
      { path: "README.md", kind: "changed", added: 6, removed: 2, type: "text" },
    ];
    const { store, connection } = createChangesHarness(
      {
        "post:1": {
          files: eightFiles,
          patches: {
            "crates/daemon/src/bridge.rs": { patch: "@@ -0,0 +1,1 @@\n+pub fn push() {}\n", cut: false },
          },
        },
      },
      (sync) => {
        // Also add a dropped piece touching extra files to verify dropped pieces are excluded from both.
        sync.rows.work.push({
          id: 99,
          rev: 99,
          post: 1,
          title: "已放弃的尝试",
          owner: 1,
          helpers: [],
          after: [],
          state: "done",
          stopped: false,
          result: null,
          done_at: 1798011100000,
          dropped: true,
          last: null,
          branch: {
            name: "post-112/dropped",
            into: "master",
            files: 2,
            added: 50,
            removed: 10,
            paths: ["unused1.rs", "unused2.rs"],
            folder: null,
            merged: false,
          },
        });
      },
    );

    _resetRouteForTests({ page: "post", project: 1, postN: 112, comment: null });
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const sideBtn = host.querySelector<HTMLButtonElement>("[data-post] aside button.change")!;
    expect(sideBtn).not.toBeNull();
    expect(sideBtn.textContent).toContain(t.work.files(8));
    expect(sideBtn.textContent).not.toContain(t.work.files(9));

    await act(async () => sideBtn.click());
    await waitFor(() => document.querySelector(".changes-sheet .diff-lines") !== null);
    expect(document.querySelector(".changes-sheet header")?.textContent).toContain(t.work.files(8));
  });

  it("omits an unverified sidebar file count when multiple pieces include truncated/legacy paths, then shows the exact count in the dialog", async () => {
    const t = getText();
    const { store, connection } = createChangesHarness(
      {
        "post:1": {
          files: [
            { path: "a.rs", kind: "changed", added: 5, removed: 1, type: "text" },
            { path: "b.rs", kind: "changed", added: 3, removed: 0, type: "text" },
          ],
          total: 205,
          patches: { "a.rs": { patch: "@@ -1,1 +1,1 @@\n-old\n+new\n", cut: false } },
        },
      },
      (sync) => {
        // Simulate a piece whose `paths` was truncated (or from before `paths` was recorded).
        sync.rows.work[0].branch!.paths = [];
      },
    );

    _resetRouteForTests({ page: "post", project: 1, postN: 112, comment: null });
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const sideBtn = host.querySelector<HTMLButtonElement>("[data-post] aside button.change")!;
    expect(sideBtn).not.toBeNull();
    expect(sideBtn.textContent).toContain(t.changes.openPost);
    expect(sideBtn.textContent).not.toContain(t.work.files(9));

    await act(async () => sideBtn.click());
    await waitFor(() => document.querySelector(".changes-sheet .diff-lines") !== null);
    expect(document.querySelector(".changes-sheet header")?.textContent).toContain(t.work.files(205));
  });
});
