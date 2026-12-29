// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Api, ChangeRoot, Group } from "../../lib/api";
import { actions, getState } from "../../lib/store";
import { ChangesList } from "./ChangesList";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../design", () => ({ Avatar: () => null, Icon: () => null }));

const changes = vi.fn();
const one = { path: "C:/app", name: "app", branch: "one", files: [], ahead: [{ sha: "a" }], recent: [] };
const roots = [one as unknown as ChangeRoot];

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  changes.mockReset();
  const groups = [{ id: 1, name: "app", cwd: "C:/app" } as Group];
  Object.assign(getState(), { api: { changes } as unknown as Api, groups, active: 1, changes: {}, error: null });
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
