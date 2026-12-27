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
  it("preserves existing step rows and animates only the newly arrived step when the 5-step window slides", () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    const initial = [1, 2, 3, 4, 5].map(action);
    act(() => root!.render(<Usage run={makeRun(5)} recent={initial} />));

    const beforeRows = [...host.querySelectorAll(".usage-line")];
    expect(beforeRows).toHaveLength(5);
    expect(arriveMock).not.toHaveBeenCalled();

    const shifted = [2, 3, 4, 5, 6].map(action);
    act(() => root!.render(<Usage run={makeRun(6)} recent={shifted} />));

    const afterRows = [...host.querySelectorAll(".usage-line")];
    expect(afterRows).toHaveLength(5);
    expect(afterRows[0]).toBe(beforeRows[1]);
    expect(afterRows[1]).toBe(beforeRows[2]);
    expect(afterRows[2]).toBe(beforeRows[3]);
    expect(afterRows[3]).toBe(beforeRows[4]);
    expect(afterRows[4]).not.toBe(beforeRows[4]);
    expect(afterRows[4].querySelector(".seq")?.textContent).toBe("6");
    expect(arriveMock).toHaveBeenCalledTimes(1);
    expect(arriveMock).toHaveBeenCalledWith(afterRows[4], 0, 4);
  });
});
