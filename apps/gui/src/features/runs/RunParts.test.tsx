// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Action, Run } from "../../lib/api";
import { Usage } from "./RunParts";

const arriveMock = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock("../../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../../design/motion", () => ({
  arrive: arriveMock,
  ms: () => 0,
  reduced: () => true,
  reveal: vi.fn(),
  roll: vi.fn(),
}));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  arriveMock.mockReset();
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function makeRun(steps: number): Run {
  return {
    id: 1,
    group_id: 1,
    member_id: 1,
    member: "pip",
    engine: "agy",
    status: "running",
    started_at: "2026-12-28T00:00:00Z",
    ended_at: null,
    log_path: "run.log",
    steps,
    tokens: null,
    context: null,
    files: [],
    error: null,
  };
}

function action(n: number): Action {
  return { kind: "read", target: `file-${n}.ts` };
}

describe("Usage", () => {
  it("shows the newest step once and, unfolded, the earlier steps, changed files and usage figures, and animates only newly arrived steps", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    const initial = [1, 2, 3, 4, 5].map(action);
    const runWithExtras: Run = {
      ...makeRun(5),
      files: ["src/a.ts"],
      tokens: { input: 100, cache_read: 0, cache_write: 0, output: 50 },
      context: { used: 1000, size: 10000 },
    };
    act(() => root!.render(<Usage run={runWithExtras} recent={initial} />));

    expect(host.querySelectorAll(".usage-line")).toHaveLength(1);
    act(() => host!.querySelector<HTMLButtonElement>(".profile-fold")!.click());

    const beforeSteps = [...host.querySelectorAll(":is(.usage, .usage-details) > .usage-line:not(.usage-files)")];
    expect(beforeSteps).toHaveLength(5);
    expect(beforeSteps[0].classList.contains("usage-now")).toBe(true);
    expect(beforeSteps[0].querySelector(".seq")?.textContent).toBe("5");
    expect(beforeSteps.slice(1).map((r) => r.querySelector(".seq")?.textContent)).toEqual(["1", "2", "3", "4"]);
    expect(arriveMock).not.toHaveBeenCalled();

    // Order: newest step -> earlier steps -> changed files -> usage figures
    const filesEl = host.querySelector(".usage-files")!;
    const figuresEl = host.querySelector(".usage-figures")!;
    expect(beforeSteps[0].compareDocumentPosition(beforeSteps[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(beforeSteps[4].compareDocumentPosition(filesEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(filesEl.compareDocumentPosition(figuresEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const shifted = [2, 3, 4, 5, 6].map(action);
    act(() => root!.render(<Usage run={{ ...runWithExtras, steps: 6 }} recent={shifted} />));

    const afterSteps = [...host.querySelectorAll(":is(.usage, .usage-details) > .usage-line:not(.usage-files)")];
    expect(afterSteps).toHaveLength(5);
    expect(afterSteps[0].querySelector(".seq")?.textContent).toBe("6");
    expect(afterSteps.slice(1).map((r) => r.querySelector(".seq")?.textContent)).toEqual(["2", "3", "4", "5"]);
    // Existing earlier steps (2, 3, 4) are preserved; step 5 moves from current to earlier without re-animating; only step 6 animates
    expect(afterSteps[1]).toBe(beforeSteps[2]);
    expect(afterSteps[2]).toBe(beforeSteps[3]);
    expect(afterSteps[3]).toBe(beforeSteps[4]);
    expect(arriveMock).toHaveBeenCalledTimes(1);
    expect(arriveMock).toHaveBeenCalledWith(afterSteps[0], 0, 4);
  });
});
