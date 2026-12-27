// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Seg } from "./Seg";

vi.mock("../design/motion", () => ({ animate: () => undefined }));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

describe("Seg", () => {
  it("uses type=button so clicking an option inside a form does not submit it", () => {
    const onSubmit = vi.fn((e: { preventDefault(): void }) => e.preventDefault());
    const onChange = vi.fn();

    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <form onSubmit={onSubmit}>
          <Seg
            options={[
              { value: "first", label: "First" },
              { value: "last", label: "Last" },
            ]}
            value="first"
            onChange={onChange}
            label="Order"
          />
        </form>,
      ),
    );

    const buttons = host.querySelectorAll<HTMLButtonElement>("button[role=tab]");
    expect(buttons).toHaveLength(2);
    expect(buttons[0].type).toBe("button");
    expect(buttons[1].type).toBe("button");

    act(() => buttons[1].click());
    expect(onChange).toHaveBeenCalledWith("last");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
