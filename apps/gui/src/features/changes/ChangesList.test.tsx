// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Api, type Card, type ChangeRoot, type Group, remoteKey } from "../../lib/api";
import { actions, getState } from "../../lib/store";
import { set } from "../../lib/store/state";
import { ChangesList } from "./ChangesList";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../design", () => ({ Avatar: () => null, Icon: () => null }));

const changes = vi.fn();
const one = { path: "C:/app", name: "app", branch: "one", files: [], ahead: [{ sha: "a" }], recent: [] };
const roots = [one as unknown as ChangeRoot];

const file = (path: string) => ({ path, status: "M", added: 3, removed: 1 });
const commit = (sha: string) => ({ sha, subject: `commit ${sha}`, when: "1m ago" });
const mkRoot = (over: Partial<ChangeRoot> & { path: string; name: string; branch: string }): ChangeRoot => ({
  kind: "worktree",
  base: "main",
  files: [],
  ahead: [],
  recent: [],
  ...over,
});

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  changes.mockReset();
  const groups = [{ id: 1, name: "app", cwd: "C:/app" } as Group];
  set({
    api: { changes } as unknown as Api,
    groups,
    active: 1,
    changes: {},
    cards: {},
    members: {},
    error: null,
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<ChangesList groupId={1} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const read = () => act(() => actions.readChanges(1));
const pane = () => host.querySelector<HTMLElement>(".pane-state");

it("says why the changes could not be read, and Retry reads them again", async () => {
  expect(pane()?.dataset.state).toBe("loading");
  changes.mockRejectedValueOnce(new Error("no access"));
  await read();
  expect(pane()?.dataset.state).toBe("failed");
  expect(pane()?.textContent).toContain("no access");

  let answer = (_: { roots: ChangeRoot[] }) => {};
  changes.mockReturnValueOnce(
    new Promise((done) => {
      answer = done;
    }),
  );
  act(() => pane()!.querySelector("button")!.click());
  expect(pane()?.dataset.state).toBe("loading");
  await act(async () => answer({ roots }));
  expect(pane()).toBeNull();
  expect(host.querySelector(".changes-list section")).not.toBeNull();
  expect(getState().changes[1].error).toBeUndefined();
});

it("keeps showing the earlier list when a later read fails", async () => {
  changes.mockResolvedValueOnce({ roots });
  await read();
  changes.mockRejectedValueOnce(new Error("no access"));
  await read();
  expect(pane()).toBeNull();
  expect(getState().changes[1].roots).toBe(roots);
  expect(getState().error).toContain("no access");
});

it("a list read only in part stays, with the reason below it", async () => {
  changes.mockResolvedValueOnce({ roots, partial: true, stale: true }).mockRejectedValueOnce(new Error("no access"));
  await read();
  expect(host.querySelector(".changes-list section")).not.toBeNull();
  expect(pane()?.dataset.state).toBe("failed");
});

it("says everything is committed only where there are commits", async () => {
  const clean = { ...one, ahead: [] };
  changes.mockResolvedValueOnce({ roots: [clean] });
  await read();
  expect(pane()?.textContent).toBe("noneInProject");
  changes.mockResolvedValueOnce({ roots: [{ ...clean, recent: [{ sha: "b" }] }] });
  await read();
  expect(pane()?.textContent).toBe("allCommitted");
});

it("in a thread shows This thread first and folds Rest of the project with unassigned repos", async () => {
  const groups = [
    { id: 1, name: "app", cwd: "C:/app", threads: true } as Group,
    { id: 10, name: "app", title: "UI overhaul", project: 1, cwd: "C:/app" } as Group,
    { id: 20, name: "app", title: "Billing", project: 1, cwd: "C:/app" } as Group,
  ];
  const projectRoots: ChangeRoot[] = [
    mkRoot({ path: "C:/app", name: "app", kind: "repo", branch: "main", files: [file("README.md")] }),
    mkRoot({
      path: "C:/app.wt/101",
      name: "101",
      branch: "q/101-panel",
      card: 101,
      thread: 10,
      files: [file("Panel.tsx")],
    }),
    mkRoot({
      path: "C:/app.wt/102",
      name: "102",
      branch: "q/102-css",
      card: 102,
      thread: 10,
      ahead: [commit("abc")],
    }),
    mkRoot({
      path: "C:/app.wt/201",
      name: "201",
      branch: "q/201-invoice",
      card: 201,
      thread: 20,
      files: [file("Invoice.tsx")],
    }),
    mkRoot({
      path: "C:/app.wt/301",
      name: "301",
      branch: "q/301-main",
      card: 301,
      files: [file("main.rs")],
    }),
  ];
  act(() =>
    set({
      groups,
      active: 10,
      cards: {
        1: [{ id: 301, title: "Main task" } as Card],
        10: [{ id: 101, title: "Panel card" } as Card, { id: 102, title: "CSS card" } as Card],
        20: [{ id: 201, title: "Invoice card" } as Card],
      },
    }),
  );
  changes.mockResolvedValueOnce({ roots: projectRoots });
  await read();

  const group = host.querySelector<HTMLElement>(".changes-group");
  expect(group?.querySelector(".line-head")?.textContent).toBe("thisThread");
  const ownTitles = [...group!.querySelectorAll(".change-head .task-title")].map((el) => el.textContent);
  expect(ownTitles).toEqual(["Panel card", "CSS card"]);
  // single working root in this thread starts expanded
  expect(group!.querySelectorAll(".change-head")[0].getAttribute("aria-expanded")).toBe("true");

  const rest = host.querySelector<HTMLElement>(".changes-section");
  const restBtn = rest!.querySelector<HTMLButtonElement>(".quiet-line")!;
  expect(restBtn.textContent).toContain("restOfProject");
  expect(restBtn.textContent).toContain("3");
  expect(restBtn.getAttribute("aria-expanded")).toBe("false");
  expect(rest!.querySelectorAll(".change-head")).toHaveLength(0);

  act(() => restBtn.click());
  expect(restBtn.getAttribute("aria-expanded")).toBe("true");
  const restTitles = [...rest!.querySelectorAll(".change-head .task-title")].map((el) => el.textContent);
  expect(restTitles).toEqual(["main", "Invoice card", "Main task"]);

  // Switching to another thread updates immediately without re-reading changes, and keeps fold state per thread
  expect(changes).toHaveBeenCalledTimes(1);
  act(() => set({ active: 20 }));
  expect(changes).toHaveBeenCalledTimes(1);
  expect([...host.querySelectorAll(".changes-group .change-head .task-title")].map((el) => el.textContent)).toEqual([
    "Invoice card",
  ]);
  const restBtn20 = host.querySelector<HTMLButtonElement>(".changes-section .quiet-line")!;
  expect(restBtn20.getAttribute("aria-expanded")).toBe("false");
  expect(restBtn20.textContent).toContain("4");
});

it("matches a thread's changes on a paired remote computer and via card fallback", async () => {
  const project = remoteKey(2, 1);
  const thread = remoteKey(2, 10);
  const groups = [
    { id: project, name: "mac-app", cwd: "/mac/app", host: 2, threads: true } as Group,
    { id: thread, name: "mac-app", title: "Remote thread", project, cwd: "/mac/app", host: 2 } as Group,
  ];
  const projectRoots: ChangeRoot[] = [
    mkRoot({
      path: "/mac/app.wt/1",
      name: "1",
      branch: "q/1-remote",
      card: 1,
      thread: 10,
      files: [file("a.ts")],
    }),
    mkRoot({
      path: "/mac/app.wt/2",
      name: "2",
      branch: "q/2-legacy",
      card: 2,
      files: [file("b.ts")],
    }),
    mkRoot({ path: "/mac/app", name: "app", kind: "repo", branch: "main", files: [file("c.ts")] }),
  ];
  act(() => {
    set({
      groups,
      active: thread,
      cards: { [thread]: [{ id: 1, title: "Remote card" } as Card, { id: 2, title: "Legacy card" } as Card] },
      changes: { [project]: { cwd: "/mac/app", roots: projectRoots, hidden: 0, partial: false } },
    });
    root.render(<ChangesList groupId={project} />);
  });

  expect([...host.querySelectorAll(".changes-group .change-head .task-title")].map((el) => el.textContent)).toEqual([
    "Remote card",
    "Legacy card",
  ]);
  expect(host.querySelector(".changes-section .quiet-line")?.textContent).toContain("restOfProject");
  expect(host.querySelector(".changes-section .quiet-line")?.textContent).toContain("1");
});

it("shows the project's changes at once when a thread has none of its own, and in the Main thread", async () => {
  const groups = [
    { id: 1, name: "app", cwd: "C:/app", threads: true } as Group,
    { id: 10, name: "app", title: "Empty thread", project: 1, cwd: "C:/app" } as Group,
    { id: 20, name: "app", title: "Other thread", project: 1, cwd: "C:/app" } as Group,
  ];
  const projectRoots: ChangeRoot[] = [
    // clean worktree in thread 10 has no changes, so thread 10 has nothing of its own
    mkRoot({ path: "C:/app.wt/10", name: "10", branch: "q/10-clean", card: 10, thread: 10, recent: [commit("c1")] }),
    mkRoot({
      path: "C:/app.wt/20",
      name: "20",
      branch: "q/20-work",
      card: 20,
      thread: 20,
      files: [file("x.ts")],
    }),
    mkRoot({ path: "C:/app", name: "app", kind: "repo", branch: "main", ahead: [commit("c2")] }),
  ];
  act(() =>
    set({
      groups,
      active: 10,
      cards: { 20: [{ id: 20, title: "Other work" } as Card] },
    }),
  );
  changes.mockResolvedValueOnce({ roots: projectRoots });
  await read();

  expect(host.querySelector(".changes-group")).toBeNull();
  expect(host.textContent).not.toContain("thisThread");
  expect(host.textContent).not.toContain("restOfProject");
  expect([...host.querySelectorAll(".change-head .task-title")].map((el) => el.textContent)).toEqual(["Other work"]);
  const waitBtn = host.querySelector<HTMLButtonElement>(".changes-section .quiet-line")!;
  expect(waitBtn.textContent).toContain("waitingToMerge");
  expect(waitBtn.textContent).toContain("1");
  act(() => waitBtn.click());
  expect([...host.querySelectorAll(".change-head .task-title")].map((el) => el.textContent)).toEqual([
    "Other work",
    "main",
  ]);

  // Main thread also shows everything without splitting
  act(() => set({ active: 1 }));
  expect(host.querySelector(".changes-group")).toBeNull();
  expect(host.textContent).not.toContain("thisThread");
  expect(host.textContent).not.toContain("restOfProject");
  expect([...host.querySelectorAll(".change-head .task-title")].map((el) => el.textContent)).toEqual([
    "Other work",
    "main",
  ]);
});

it("shows a Commits line at the end when repositories exist, and clicking opens Commits", async () => {
  // Hidden while loading or when the project has no repositories
  expect(host.querySelector(".changes-commits")).toBeNull();
  changes.mockResolvedValueOnce({ roots: [] });
  await read();
  expect(host.querySelector(".changes-commits")).toBeNull();

  // Shown when everything is committed as well as when there are changes
  const clean = { ...one, ahead: [], recent: [commit("b")] };
  changes.mockResolvedValueOnce({ roots: [clean] });
  await read();
  const commitsBtn = host.querySelector<HTMLButtonElement>(".changes-commits");
  expect(commitsBtn?.textContent).toBe("commits");
  expect(commitsBtn?.getAttribute("aria-haspopup")).toBeNull();

  const showTab = vi.spyOn(actions, "showTab").mockImplementation(() => {});
  try {
    act(() => commitsBtn!.click());
    expect(showTab).toHaveBeenCalledWith("graph");
  } finally {
    showTab.mockRestore();
  }
});
