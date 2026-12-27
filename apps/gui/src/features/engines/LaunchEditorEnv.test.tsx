// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Api, EngineLaunch } from "../../lib/api";
import { getState } from "../../lib/store";
import { LaunchEditor } from "./LaunchEditor";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

let host: HTMLDivElement;
let root: Root;

const initialLaunch: EngineLaunch = {
  config: {
    executable: null,
    args: [],
    env: [
      { key: "FIRST", value: "1" },
      { key: "SECOND", value: "2" },
    ],
    args_first: false,
    shell: false,
  },
  preview: {
    argv: [],
    env: [],
    cwd: "/repo",
    resolved: "/usr/bin/claude",
    shell: null,
    notes: [],
  },
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  Object.assign(getState(), {
    api: {
      launch: vi.fn().mockResolvedValue(initialLaunch),
      previewLaunch: vi.fn().mockResolvedValue({ preview: initialLaunch.preview }),
    } as unknown as Api,
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("keeps DOM identity of remaining env rows when removing an earlier row", async () => {
  await act(async () => {
    root.render(<LaunchEditor engine="claude" />);
  });

  const rowsBefore = host.querySelectorAll<HTMLDivElement>(".launch-env-row");
  expect(rowsBefore).toHaveLength(2);
  const secondKeyInputBefore = rowsBefore[1].querySelectorAll("input")[0];
  expect(secondKeyInputBefore.value).toBe("SECOND");

  const removeFirst = rowsBefore[0].querySelector<HTMLButtonElement>("button")!;
  await act(async () => {
    removeFirst.click();
  });

  const rowsAfter = host.querySelectorAll<HTMLDivElement>(".launch-env-row");
  expect(rowsAfter).toHaveLength(1);
  const remainingKeyInput = rowsAfter[0].querySelectorAll("input")[0];
  expect(remainingKeyInput.value).toBe("SECOND");
  expect(remainingKeyInput).toBe(secondKeyInputBefore);
});
