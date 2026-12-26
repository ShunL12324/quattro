// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RunLog } from "./RunLog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "en" } }),
}));

vi.mock("../../design", () => ({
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

const SAMPLE_LOG =
  [
    {
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Server reads `postal_code`, not `zip`." },
          { type: "tool_use", id: "1", name: "Bash", input: { command: "pnpm test" } },
        ],
      },
    },
    {
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "1", content: "FAIL: expected postal_code", is_error: true }],
      },
    },
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "2", name: "Bash", input: { command: "pnpm test" } }] },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "2", content: "PASS", is_error: false }] },
    },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n") + "\n";

describe("RunLog", () => {
  it("uses PaneState for loading, empty and failed states", () => {
    const loading = render(<RunLog text={null} />);
    expect(loading.querySelector('.pane-state[data-state="loading"]')?.textContent).toContain("runLog.loading");

    act(() => root!.render(<RunLog text="" />));
    expect(loading.querySelector('.pane-state[data-state="empty"]')?.textContent).toContain("runLog.empty");

    const onRetry = vi.fn();
    act(() => root!.render(<RunLog text={null} error={new Error("disk full")} onRetry={onRetry} />));
    expect(loading.querySelector('.pane-state[data-state="failed"]')?.textContent).toContain("disk full");
    act(() => loading.querySelector<HTMLButtonElement>(".pane-state button")!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("opens failed output by default, labels truncated step counts, and formats inline code", () => {
    const el = render(<RunLog text={SAMPLE_LOG} earlier={{ load: vi.fn(), busy: false }} />);
    expect(el.querySelector(".runlog-bar")?.textContent).toContain("runLog.lastSteps");

    const codes = [...el.querySelectorAll(".runlog-step--text code")].map((n) => n.textContent);
    expect(codes).toEqual(["postal_code", "zip"]);

    const details = [...el.querySelectorAll<HTMLDetailsElement>(".runlog-body details")];
    expect(details).toHaveLength(2);
    expect(details[0].open).toBe(true);
    expect(details[1].open).toBe(false);
  });
});
