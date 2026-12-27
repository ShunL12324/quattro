// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const dialogOpen = vi.hoisted(() => vi.fn<() => Promise<string | null>>());

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: dialogOpen }));
vi.mock("../design", () => ({ GroupMark: () => null, Icon: () => null }));
vi.mock("../features/members/models", () => ({ useDefaultEngine: () => "claude" }));
vi.mock("../features/members/setup", () => ({ SetupFields: () => null }));
vi.mock("../lib/api", () => ({
  inTauri: true,
  isRemote: () => false,
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
vi.mock("../lib/store", () => ({
  useStore: (select: (s: { api: Record<string, unknown>; groups: never[] }) => unknown) =>
    select({ api: {}, groups: [] }),
  actions: {},
}));
vi.mock("../ui/Dialog", () => ({
  Dialog: ({ children, foot }: { children: ReactNode; foot?: ReactNode }) => (
    <div>
      {children}
      {foot}
    </div>
  ),
}));

import { NewGroup } from "./NewGroup";

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  dialogOpen.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows folder picker failures inline instead of leaving an unhandled rejection", async () => {
  dialogOpen.mockRejectedValueOnce(new Error("picker unavailable"));
  act(() => root.render(<NewGroup onClose={() => {}} />));
  const pickButton = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("newGroup.dir.pick"));
  expect(pickButton).toBeTruthy();

  await act(async () => {
    pickButton!.click();
    await Promise.resolve();
  });

  expect(host.querySelector('[role="alert"]')?.textContent).toBe("picker unavailable");
});
