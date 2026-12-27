// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Api, Graph, GraphCommit, Group } from "../../lib/api";
import { getState } from "../../lib/store";
import { GraphTab } from "./GraphTab";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../design", () => ({ Avatar: () => null, Icon: () => null }));
vi.mock("../../design/helpers", () => ({ useForms: () => ({}) }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 44,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, start: index * 44 })),
    scrollToIndex: vi.fn(),
  }),
}));
vi.mock("../../ui/Select", () => ({
  Select: ({
    value,
    onChange,
    items,
  }: {
    value: string;
    onChange: (v: string) => void;
    items: { id: string; label: string }[];
  }) => (
    <select data-testid="repo-select" value={value} onChange={(e) => onChange(e.target.value)}>
      {items.map((item) => (
        <option key={item.id} value={item.id}>
          {item.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("../changes/DiffReader", () => ({
  DiffPage: ({ shows, title, sub }: { shows: string; title: string; sub: string }) => (
    <div data-testid="diff-page" data-shows={shows} data-title={title} data-sub={sub} />
  ),
}));

const graphSpy = vi.fn();
const diffSpy = vi.fn();

function commit(sha: string, subject: string): GraphCommit {
  return {
    sha,
    short: sha.slice(0, 7),
    parents: [],
    subject,
    author: "alice",
    committed_at: "2026-12-27T10:00:00Z",
    refs: [],
  };
}

function makeGraph(root: string, name: string, commits: GraphCommit[], extra: Partial<Graph> = {}): Graph {
  return {
    root,
    root_name: name,
    roots: [
      { path: "/repo-a", name: "repo-a", kind: "repo" },
      { path: "/repo-b", name: "repo-b", kind: "repo" },
    ],
    head: "main",
    worktrees: [],
    commits,
    has_more: false,
    next_before: null,
    ...extra,
  };
}

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  graphSpy.mockReset();
  diffSpy.mockReset();
  const groups = [{ id: 1, name: "app", cwd: "/repo-a" } as Group];
  Object.assign(getState(), {
    api: { graph: graphSpy, diff: diffSpy } as unknown as Api,
    groups,
    active: 1,
    members: { 1: [] },
    changes: {},
    changesSeq: 0,
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const subjects = () => [...host.querySelectorAll(".graph-subject")].map((el) => el.textContent);

describe("GraphTab pagination and errors (G10)", () => {
  it("ignores an in-flight older page after switching repositories", async () => {
    let resolvePage2!: (g: Graph) => void;
    const repoACommits = Array.from({ length: 20 }, (_, i) => commit(`aaaa${String(i).padStart(4, "0")}`, `A-${i}`));
    const repoBCommits = [commit("bbbb0001", "B-0")];

    graphSpy
      .mockResolvedValueOnce(makeGraph("/repo-a", "repo-a", repoACommits, { has_more: true, next_before: "20" }))
      .mockReturnValueOnce(
        new Promise<Graph>((r) => {
          resolvePage2 = r;
        }),
      )
      .mockResolvedValueOnce(makeGraph("/repo-b", "repo-b", repoBCommits, { has_more: false, next_before: null }));

    await act(async () => {
      root.render(<GraphTab groupId={1} />);
    });
    // Auto-pagination kicked off page 2 for repo-a; now switch to repo-b before page 2 settles.
    expect(graphSpy).toHaveBeenCalledTimes(2);
    expect(graphSpy).toHaveBeenNthCalledWith(2, 1, { root: "/repo-a", limit: 80, before: "20" });

    const select = host.querySelector<HTMLSelectElement>('[data-testid="repo-select"]')!;
    await act(async () => {
      select.value = "/repo-b";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(subjects()).toEqual(["B-0"]);

    // Now the stale repo-a page 2 resolves: it must not mix into repo-b or flip hasMore back on.
    await act(async () => {
      resolvePage2(
        makeGraph("/repo-a", "repo-a", [commit("aaaa0099", "A-stale")], { has_more: true, next_before: "40" }),
      );
    });
    expect(subjects()).toEqual(["B-0"]);
    expect(host.querySelector(".graph-foot")).toBeNull();
  });

  it("keeps loaded commits on load-more error, stops auto-paging, and retries on click", async () => {
    const page1 = [commit("cccc0001", "C-1"), commit("cccc0002", "C-2")];
    const page2 = [commit("cccc0003", "C-3")];

    graphSpy
      .mockResolvedValueOnce(makeGraph("/repo-a", "repo-a", page1, { has_more: true, next_before: "2" }))
      .mockRejectedValueOnce(new Error("page 2 failed"))
      .mockResolvedValueOnce(makeGraph("/repo-a", "repo-a", page2, { has_more: false, next_before: null }));

    await act(async () => {
      root.render(<GraphTab groupId={1} />);
    });

    // Loaded commits remain visible and auto-pagination stopped after the failure.
    expect(subjects()).toEqual(["C-1", "C-2"]);
    expect(graphSpy).toHaveBeenCalledTimes(2);
    const footPane = host.querySelector<HTMLElement>(".graph-foot .pane-state")!;
    expect(footPane.dataset.state).toBe("failed");
    expect(footPane.textContent).toContain("page 2 failed");

    // Clicking Retry loads page 2 and clears the error.
    await act(async () => {
      footPane.querySelector("button")!.click();
    });
    expect(subjects()).toEqual(["C-1", "C-2", "C-3"]);
    expect(host.querySelector(".graph-foot")).toBeNull();
  });
});

describe("GraphTab worktree navigation (G16)", () => {
  it("opens a worktree HEAD commit by SHA even when it is beyond the loaded pages", async () => {
    const unloadedSha = "deadbeef1234567890abcdef1234567890abcdef";
    graphSpy.mockResolvedValueOnce(
      makeGraph("/repo-a", "repo-a", [commit("11110001", "Latest commit")], {
        worktrees: [
          { path: "/repo-a", branch: "main", head: "11110001" },
          { path: "/repo-a.wt/old", branch: "q/old-branch", owner: "bruno", head: unloadedSha },
        ],
      }),
    );
    diffSpy.mockResolvedValueOnce({ text: "diff --git a/a.ts b/a.ts\n" });

    await act(async () => {
      root.render(<GraphTab groupId={1} />);
    });

    // Open the header Actions menu and select the worktree whose HEAD is not in `commits`.
    const moreBtn = host.querySelector<HTMLButtonElement>('button[aria-label="graph.more"]')!;
    await act(async () => {
      moreBtn.click();
    });
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const wtItem = items.find((el) => el.textContent?.includes("q/old-branch"))!;
    expect(wtItem).toBeTruthy();

    await act(async () => {
      wtItem.click();
    });

    expect(diffSpy).toHaveBeenCalledWith(1, "/repo-a", unloadedSha);
    const diffPage = host.querySelector<HTMLElement>('[data-testid="diff-page"]')!;
    expect(diffPage).not.toBeNull();
    expect(diffPage.dataset.shows).toBe(unloadedSha);
    expect(diffPage.dataset.title).toBe("q/old-branch");
    expect(diffPage.dataset.sub).toContain("bruno");
    expect(diffPage.dataset.sub).toContain("deadbee");
  });
});
