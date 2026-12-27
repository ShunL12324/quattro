// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type TreeEntry } from "../../lib/api";
import { FilesTab } from "./FilesTab";

const { api, state } = vi.hoisted(() => {
  const api = {
    tree: vi.fn<(g: number, dir: string) => Promise<TreeEntry[]>>(),
    file: vi.fn(),
    fileUrl: vi.fn((_g: number, p: string) => `/file/${p}`),
  };
  const state: Record<string, unknown> = {};
  return { api, state };
});

vi.mock("../../design", () => ({ Icon: () => null }));
vi.mock("../../lib/store", async (original) => ({
  ...(await original<object>()),
  useStore: (pick: (s: unknown) => unknown) => pick(state),
}));

beforeAll(() => initI18n("en"));

const ROOT: TreeEntry[] = [{ name: "src", path: "src", dir: true, size: null }];
const SRC: TreeEntry[] = [{ name: "index.ts", path: "src/index.ts", dir: false, size: 42 }];

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  Object.assign(state, {
    api,
    runSeq: 0,
    groups: [{ id: 1, name: "App", cwd: "C:/app" }],
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

it("shows an error with Retry when a subfolder fails to load, and loads on retry", async () => {
  api.tree.mockImplementation((_g, dir) => {
    if (dir === "") return Promise.resolve(ROOT);
    return Promise.reject(new Error("permission denied"));
  });

  await act(async () => root.render(<FilesTab groupId={1} />));

  // Expand `src` subfolder -> fails
  const folder = host.querySelector<HTMLButtonElement>('[data-path="src"]')!;
  await act(async () => folder.click());

  const group = host.querySelector<HTMLElement>(".tree-group")!;
  const pane = group.querySelector<HTMLElement>(".pane-state")!;
  expect(pane.dataset.state).toBe("failed");
  expect(pane.textContent).toContain("Couldn't read the folder");
  expect(pane.textContent).toContain("permission denied");

  // Retry succeeds and shows subfolder contents
  api.tree.mockImplementation((_g, dir) => Promise.resolve(dir === "" ? ROOT : SRC));
  await act(async () => pane.querySelector<HTMLButtonElement>("button")!.click());

  expect(group.querySelector(".pane-state")).toBeNull();
  expect(group.querySelector('[data-path="src/index.ts"]')).not.toBeNull();
});
