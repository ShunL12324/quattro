// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GroupSettings } from "./GroupSettings";

const updateGroup = vi.fn();
const reload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
const mockState = {
  api: {
    updateGroup,
    deleteGroup: vi.fn(),
  },
  groups: [
    {
      id: 1,
      name: "Quattro",
      cwd: "/repo/quattro",
      created_at: "2026-01-10T09:00:00Z",
      im_channel: null,
    },
  ],
  im: [],
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
  }),
}));

vi.mock("../../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../../lib/store", () => ({
  actions: { reload: () => reload(), fail: vi.fn() },
  useStore: (selector: (s: typeof mockState) => unknown) => selector(mockState),
}));

vi.mock("../../ui/confirmAction", () => ({
  confirmAction: vi.fn().mockResolvedValue(false),
}));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  updateGroup.mockReset();
  reload.mockClear();
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function renderSettings() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<GroupSettings groupId={1} />));
  return host;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("GroupSettings inline errors", () => {
  it("clears the validation error and restores the value on Escape", () => {
    const el = renderSettings();
    const nameInput = el.querySelectorAll<HTMLInputElement>("input")[0];

    act(() => {
      setInputValue(nameInput, "");
    });
    expect(el.querySelector('[role="alert"]')?.textContent).toBe("settings.nameRequired");

    act(() => {
      nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    const resetInput = el.querySelectorAll<HTMLInputElement>("input")[0];
    expect(resetInput.value).toBe("Quattro");
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it("clears the validation error when the old value is typed back", () => {
    const el = renderSettings();
    const nameInput = el.querySelectorAll<HTMLInputElement>("input")[0];

    act(() => {
      setInputValue(nameInput, "   ");
    });
    expect(el.querySelector('[role="alert"]')?.textContent).toBe("settings.nameRequired");

    act(() => {
      setInputValue(nameInput, "Quattro");
    });
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it("clears a server save error on Escape", async () => {
    updateGroup.mockRejectedValueOnce(new Error("Folder does not exist"));
    const el = renderSettings();
    const cwdInput = el.querySelectorAll<HTMLInputElement>("input")[1];

    act(() => {
      cwdInput.focus();
      setInputValue(cwdInput, "/missing/dir");
    });
    await act(async () => {
      cwdInput.blur();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("Folder does not exist");

    act(() => {
      cwdInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelectorAll<HTMLInputElement>("input")[1].value).toBe("/repo/quattro");
  });
});
