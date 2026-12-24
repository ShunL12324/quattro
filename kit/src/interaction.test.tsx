// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Ask, Hit, Home, Menu, MenuItem, PostGroup, PostRow, RailRow, Writer } from "./index.ts";

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("keeps only the picked option and removes an unanswered, withdrawn question", () => {
  const ask = {
    options: ["First", "Second"],
    best: { at: 0, label: "Recommended" },
    onPick: vi.fn(),
    writer: <textarea />,
  };
  act(() => root.render(<Ask {...ask} />));
  act(() => host.querySelectorAll("button")[1].click());
  expect(ask.onPick).toHaveBeenCalledExactlyOnceWith(1);
  act(() => root.render(<Ask {...ask} picked={{ at: 1, label: "Picked" }} />));
  expect(host.textContent).toContain("Second");
  expect(host.querySelector("button, textarea")).toBeNull();
  act(() => root.render(<Ask {...ask} closed />));
  expect(host.childElementCount).toBe(0);
});

it("keeps join open, wraps focus, and returns it to the trigger on selection or Escape", () => {
  const close = vi.fn();
  const join = vi.fn();
  act(() =>
    root.render(
      <Menu label="Actions" onClose={close}>
        <MenuItem keepOpen onClick={() => {}}>
          Join
        </MenuItem>
        <Hit n={3} title="Target" time="13:07" text="Related post" tone="doing" onOpen={join} />
      </Menu>,
    ),
  );
  const trigger = host.querySelector("button")!;
  const key = (key: string) =>
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  act(() => trigger.click());
  expect(host.querySelector('[role="menu"]')?.getAttribute("popover")).toBe("manual");
  expect(document.activeElement?.textContent).toBe("Join");
  act(() => host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
  expect(close).not.toHaveBeenCalled();
  key("ArrowUp");
  expect(document.activeElement?.textContent).toContain("Target");
  act(() => (document.activeElement as HTMLButtonElement).click());
  expect(join).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(trigger);
  key("ArrowDown");
  key("Escape");
  expect(close).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(trigger);
  act(() => trigger.click());
  act(() => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(host.querySelector('[role="menu"]')).toBeNull();
});

it("accounts for an offset fixed containing block without native popovers", () => {
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.matches(".menu-panel") ? new DOMRect(168, 8, 216, 40) : new DOMRect(380, 16, 30, 28);
  });
  try {
    act(() =>
      root.render(
        <Menu label="Actions">
          <MenuItem onClick={() => {}}>Stop</MenuItem>
        </Menu>,
      ),
    );
    act(() => host.querySelector("button")!.click());
    const panel = host.querySelector<HTMLElement>(".menu-panel")!;
    expect(parseFloat(panel.style.left) + 168 + panel.offsetWidth).toBe(410);
    expect(parseFloat(panel.style.top) + 8).toBe(52);
  } finally {
    bounds.mockRestore();
  }
});

it("forwards even a copied folder with no File objects, leaves plain paste alone and sends a file without text", () => {
  const props = {
    kind: "start" as const,
    value: "",
    placeholder: "New post",
    sendLabel: "Send",
    onChange: vi.fn(),
    onFiles: vi.fn(),
    onSend: vi.fn(),
  };
  const remove = vi.fn();
  act(() => root.render(<Writer {...props} files={[{ id: 1, name: "test.txt", onRemove: remove }]} />));
  const input = host.querySelector("textarea")!;
  function paste(types: string[], files: File[] = []) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { types, files } });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  }
  expect(paste(["text/plain"])).toBe(false);
  expect(props.onFiles).not.toHaveBeenCalled();
  expect(paste(["Files"])).toBe(true);
  expect(props.onFiles).toHaveBeenCalledWith([], "paste");
  const shot = new File(["data"], "shot.png", { type: "image/png" });
  expect(paste(["Files"], [shot])).toBe(true);
  expect(props.onFiles).toHaveBeenLastCalledWith([shot], "paste");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(props.onSend).toHaveBeenCalledOnce();
  host.querySelector<HTMLButtonElement>('[data-icon="close"]')!.click();
  expect(remove).toHaveBeenCalledOnce();
  act(() => root.render(<Writer {...props} />));
  const send = host.querySelector<HTMLButtonElement>('[data-tone="primary"]')!;
  expect(send.disabled).toBe(true);
  act(() => root.render(<Writer {...props} allowEmpty />));
  expect(send.disabled).toBe(false);
});

it("keeps the keyboard's focus on a post that moves to another group", () => {
  const row = (
    <PostRow
      id="a"
      face={{ name: "vic", form: "coil", light: "rest" }}
      title="Moves"
      line=""
      working={[]}
      time="13:07"
      tone="doing"
      onOpen={() => {}}
    />
  );
  const home = (asking: boolean) => (
    <Home writer={null}>
      <PostGroup title="Asking" count={1} tone="asking">
        {asking && row}
      </PostGroup>
      <PostGroup title="Doing" count={1} tone="doing">
        {!asking && row}
      </PostGroup>
    </Home>
  );
  act(() => root.render(home(false)));
  const before = host.querySelector<HTMLElement>(".post-row")!;
  before.focus();
  act(() => root.render(home(true)));
  const after = host.querySelector('[data-tone="asking"] .post-row');
  expect(after).not.toBe(before);
  expect(document.activeElement).toBe(after);
});

it("opens a RailRow context menu on right-click and keyboard shortcuts, and restores focus", () => {
  const onOpen = vi.fn();
  const onRemove = vi.fn();
  act(() =>
    root.render(<RailRow label="Quattro" onClick={onOpen} menu={<MenuItem onClick={onRemove}>Remove</MenuItem>} />),
  );
  const row = host.querySelector<HTMLButtonElement>(".rail-row")!;

  // Right-click opens menu and focuses first menu item.
  act(() => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 64, clientY: 96 }));
  });
  expect(row.getAttribute("data-menu-open")).toBe("true");
  expect(host.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe("Quattro");
  expect(document.activeElement?.textContent).toBe("Remove");

  // Escape closes and returns focus to the row.
  act(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(row);

  // Shift+F10 opens from keyboard.
  act(() => {
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  });
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
  expect(document.activeElement?.textContent).toBe("Remove");

  // Clicking outside closes the menu.
  act(() => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(host.querySelector('[role="menu"]')).toBeNull();

  // ContextMenu key opens and clicking the item runs its handler and closes.
  act(() => {
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }));
  });
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
  act(() => {
    host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
  });
  expect(onRemove).toHaveBeenCalledOnce();
  expect(onOpen).not.toHaveBeenCalled();
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(row);
});
