// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Actions } from "./Actions";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock("../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function render(ui: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(ui));
  return host;
}

describe("Actions cascading submenu", () => {
  it("opens submenu with ArrowRight, closes only submenu with Escape/ArrowLeft, and selects child", () => {
    const picked: string[] = [];
    const el = render(
      <Actions
        label="Task actions"
        items={[
          { id: "copy", label: "Copy", icon: "copy", key: "C", onSelect: () => picked.push("copy") },
          {
            id: "assign",
            label: "Reassign",
            icon: "person",
            children: [
              { id: "mira", label: "Mira", selected: true, onSelect: () => picked.push("mira") },
              { id: "iris", label: "Iris", onSelect: () => picked.push("iris") },
            ],
          },
        ]}
      />,
    );

    const trigger = el.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!;
    act(() => trigger.click());

    const menus = () => [...el.querySelectorAll<HTMLElement>("[role=menu]")];
    expect(menus()).toHaveLength(1);

    // Move down to "Reassign" and open submenu with ArrowRight.
    act(() => {
      menus()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement?.getAttribute("data-action-id")).toBe("assign");

    act(() => {
      menus()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(menus()).toHaveLength(2);
    expect(document.activeElement?.getAttribute("data-action-id")).toBe("mira");

    // Escape closes ONLY the submenu and returns focus to the parent item.
    act(() => {
      menus()[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(menus()).toHaveLength(1);
    expect(document.activeElement?.getAttribute("data-action-id")).toBe("assign");

    // Open again, move to Iris, click to select and close both menus.
    act(() => {
      menus()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(menus()).toHaveLength(2);
    const irisBtn = menus()[1].querySelector<HTMLButtonElement>('[data-action-id="iris"]')!;
    act(() => irisBtn.click());

    expect(picked).toEqual(["iris"]);
    expect(menus()).toHaveLength(0);
  });
});
