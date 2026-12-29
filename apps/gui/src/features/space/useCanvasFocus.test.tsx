// @vitest-environment happy-dom
import { act, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CanvasViewport, type CanvasViewportHandle } from "./CanvasViewport";
import type { Job } from "./model";
import {
  type CanvasFocusController,
  type CanvasFocusPill,
  type FocusLayoutNode,
  useCanvasFocus,
  useCanvasFocusLayout,
} from "./useCanvasFocus";

interface MockBox {
  width: number;
  height: number;
  left: number;
  top: number;
}

let viewportBox: MockBox = { width: 389, height: 320, left: 10, top: 20 };
let activeObservers: FakeResizeObserver[] = [];

class FakeResizeObserver {
  private cb: ResizeObserverCallback;
  private targets = new Set<Element>();
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    activeObservers.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
    this.cb([{ target } as ResizeObserverEntry], this);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  trigger() {
    for (const target of this.targets) {
      this.cb([{ target } as ResizeObserverEntry], this);
    }
  }
}

function makeRect(box: MockBox): DOMRect {
  return {
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    right: box.left + box.width,
    bottom: box.top + box.height,
    width: box.width,
    height: box.height,
    toJSON: () => ({}),
  };
}

function makeJob(id: number, state: Job["state"], who = "Milo", after: number[] = []): Job {
  return {
    id,
    title: `T${id}`,
    who,
    state,
    says: "",
    after,
  };
}

/** Deterministic vertical/2D layout mimicking Nils's current vs history filtering and stacked cards. */
function buildLayout(jobs: readonly Job[], view: "current" | "history", customRects?: Map<number, FocusLayoutNode>) {
  const open = jobs.filter((j) => j.state !== "done");
  const visible =
    view === "current" && open.length > 0
      ? (() => {
          const keep = new Set(open.flatMap((j) => [j.id, ...j.after]));
          return jobs.filter((j) => keep.has(j.id));
        })()
      : [...jobs];

  const nodes: FocusLayoutNode[] = [];
  let y = 12;
  let width = 389;
  for (const job of visible) {
    const custom = customRects?.get(job.id);
    if (custom) {
      nodes.push(custom);
      width = Math.max(width, custom.x + custom.width + 12);
      y = Math.max(y, custom.y + custom.height + 12);
      continue;
    }
    const height = job.state === "done" ? 56 : 120;
    nodes.push({ x: 12, y, width: 365, height, row: { kind: "task", job } });
    y += height + 16;
  }
  return { nodes, width, height: Math.max(120, y) };
}

interface HarnessProps {
  project: number;
  threadId: number;
  jobs: readonly Job[];
  selectedTaskId: number | null;
  bottomInset?: number;
  customRects?: Map<number, FocusLayoutNode>;
  onClearSelection?: () => void;
  onAllTasksFinished?: (ids: number[]) => void;
  onExpose: (api: {
    focus: CanvasFocusController;
    pill: CanvasFocusPill | null;
    vp: CanvasViewportHandle | null;
    nodes: FocusLayoutNode[];
  }) => void;
}

function Harness({
  project,
  threadId,
  jobs,
  selectedTaskId,
  bottomInset = 0,
  customRects,
  onClearSelection,
  onAllTasksFinished,
  onExpose,
}: HarnessProps) {
  const viewportRef = useRef<CanvasViewportHandle>(null);
  const focus = useCanvasFocus({
    project,
    threadId,
    jobs,
    selectedTaskId,
    viewportRef,
    bottomInset,
    onClearSelection,
    onAllTasksFinished,
  });
  const layout = buildLayout(jobs, focus.view, customRects);
  const pill = useCanvasFocusLayout(focus, layout.nodes);
  useLayoutEffect(() => {
    onExpose({ focus, pill, vp: viewportRef.current, nodes: layout.nodes });
  });

  return (
    <CanvasViewport
      ref={viewportRef}
      worldWidth={layout.width}
      worldHeight={layout.height}
      resetKey={focus.resetKey}
      bottomInset={bottomInset}
      onUserInteract={focus.onUserInteract}
      onUserReset={focus.onUserReset}
      onTransformChange={focus.onTransformChange}
      onViewportSize={focus.onViewportSize}
    >
      {layout.nodes.map((node) => {
        const id = node.row.kind === "task" && "job" in node.row ? node.row.job.id : 0;
        return <div key={id} data-card-id={id} />;
      })}
    </CanvasViewport>
  );
}

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  viewportBox = { width: 389, height: 320, left: 10, top: 20 };
  activeObservers = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);

  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-canvas-viewport") ? viewportBox.width : 120;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-canvas-viewport") ? viewportBox.height : 48;
    },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return makeRect(viewportBox);
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function getViewport(): HTMLDivElement {
  const el = host.querySelector<HTMLDivElement>("[data-canvas-viewport]");
  if (!el) throw new Error("Missing [data-canvas-viewport]");
  return el;
}

function wheel(init: WheelEventInit) {
  return new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useCanvasFocus", () => {
  it("never treats first load or project/thread switches as new arrivals, including non-contiguous and negative IDs", async () => {
    let latest!: Parameters<HarnessProps["onExpose"]>[0];
    const jobsA = [makeJob(104, "done"), makeJob(158, "run", "Lin", [104]), makeJob(-10.5, "ask", "Nora")];
    const jobsB = [makeJob(501, "done"), makeJob(799, "run", "Ada", [501])];

    await act(async () => {
      root.render(
        <Harness
          project={1}
          threadId={10}
          jobs={jobsA}
          selectedTaskId={null}
          onExpose={(api) => {
            latest = api;
          }}
        />,
      );
    });
    await flushMicrotasks();

    expect(latest.focus.view).toBe("current");
    expect(latest.focus.resetKey).toBe("1:10");
    expect(latest.pill).toBeNull();

    // Switch thread, then switch project with the same threadId: resetKey changes and no false arrival fires.
    await act(async () => {
      root.render(
        <Harness
          project={1}
          threadId={20}
          jobs={jobsB}
          selectedTaskId={null}
          onExpose={(api) => {
            latest = api;
          }}
        />,
      );
    });
    await flushMicrotasks();
    expect(latest.focus.resetKey).toBe("1:20");
    expect(latest.pill).toBeNull();

    await act(async () => {
      root.render(
        <Harness
          project={2}
          threadId={20}
          jobs={jobsA}
          selectedTaskId={null}
          onExpose={(api) => {
            latest = api;
          }}
        />,
      );
    });
    await flushMicrotasks();
    expect(latest.focus.resetKey).toBe("2:20");
    expect(latest.pill).toBeNull();
  });

  it("auto-focuses repeated independent, linked, and join tasks when idle after 36 finished tasks", async () => {
    let latest!: Parameters<HarnessProps["onExpose"]>[0];
    const onAllTasksFinished = vi.fn();
    const done36 = Array.from({ length: 36 }, (_, i) => makeJob(101 + i, "done", "Lin"));

    const renderWith = async (jobs: readonly Job[]) => {
      await act(async () => {
        root.render(
          <Harness
            project={1}
            threadId={37}
            jobs={jobs}
            selectedTaskId={null}
            onAllTasksFinished={onAllTasksFinished}
            onExpose={(api) => {
              latest = api;
            }}
          />,
        );
      });
      await flushMicrotasks();
    };

    await renderWith(done36);
    expect(latest.focus.view).toBe("current");
    expect(latest.nodes).toHaveLength(36);

    // 1. Independent task 201 arrives while idle -> current view narrows to 201 and brings it into view.
    const step1 = [...done36, makeJob(201, "run", "Milo")];
    await renderWith(step1);
    expect(latest.focus.view).toBe("current");
    expect(latest.pill).toBeNull();
    expect(latest.nodes.map((n) => (n.row.kind === "task" && "job" in n.row ? n.row.job.id : -1))).toEqual([201]);
    expect(latest.vp!.isRectInView(latest.nodes[0])).toBe(true);

    // 2. Task 201 finishes -> notifies onAllTasksFinished and reveals finished 201 cleanly.
    const step2 = [...done36, makeJob(201, "done", "Milo")];
    await renderWith(step2);
    expect(onAllTasksFinished).toHaveBeenCalledWith([201]);
    const rect201 = latest.nodes.find((n) => n.row.kind === "task" && "job" in n.row && n.row.job.id === 201)!;
    expect(latest.vp!.isRectInView(rect201)).toBe(true);

    // 3. Linked task 202 (after 201), parallel task 203, and join task 204 (after 202, 203) stay in view.
    const step3 = [...step2, makeJob(202, "run", "Milo", [201])];
    await renderWith(step3);
    expect(latest.focus.view).toBe("current");
    expect(latest.pill).toBeNull();
    expect(latest.nodes.map((n) => (n.row.kind === "task" && "job" in n.row ? n.row.job.id : -1))).toEqual([201, 202]);

    const step4 = [...step3, makeJob(203, "run", "Ada"), makeJob(204, "run", "Rui", [202, 203])];
    await renderWith(step4);
    const rect204 = latest.nodes.find((n) => n.row.kind === "task" && "job" in n.row && n.row.job.id === 204)!;
    expect(latest.vp!.isRectInView(rect204)).toBe(true);
    expect(latest.pill).toBeNull();
  });

  it("holds anchor card steady when new tasks arrive while reading 36 finished tasks, then Show brings them into view", async () => {
    let latest!: Parameters<HarnessProps["onExpose"]>[0];
    const onClearSelection = vi.fn();
    const done36 = Array.from({ length: 36 }, (_, i) => makeJob(101 + i, "done", "Lin"));

    const renderWith = async (jobs: readonly Job[], selectedTaskId: number | null = null) => {
      await act(async () => {
        root.render(
          <Harness
            project={1}
            threadId={37}
            jobs={jobs}
            selectedTaskId={selectedTaskId}
            onClearSelection={onClearSelection}
            onExpose={(api) => {
              latest = api;
            }}
          />,
        );
      });
      await flushMicrotasks();
    };

    await renderWith(done36);

    // User scrolls down to read older card 115.
    await act(async () => {
      getViewport().dispatchEvent(wheel({ deltaY: 1000 }));
    });
    await flushMicrotasks();

    const anchorNodeBefore = latest.nodes.find((n) => n.row.kind === "task" && "job" in n.row && n.row.job.id === 115)!;
    const screenYBefore = latest.vp!.getTransform().y + anchorNodeBefore.y * latest.vp!.getTransform().scale;

    // Live new task 201 is inserted at the TOP of the map (pushing all 36 finished cards down by +136px).
    const withNewTop = [makeJob(201, "run", "Milo"), ...done36];
    await renderWith(withNewTop);

    // View seamlessly preserved all 36 finished cards in "history", anchor card did not budge, and Show pill appeared.
    expect(latest.focus.view).toBe("history");
    const anchorNodeAfter = latest.nodes.find((n) => n.row.kind === "task" && "job" in n.row && n.row.job.id === 115)!;
    const screenYAfter = latest.vp!.getTransform().y + anchorNodeAfter.y * latest.vp!.getTransform().scale;
    expect(screenYAfter).toBeCloseTo(screenYBefore, 1);
    expect(latest.pill).toEqual({ kind: "new-task", taskId: 201, who: "Milo" });

    // Second live task 202 also arrives at top while still reading -> anchor STILL steady, pill updates to newest.
    const withSecondTop = [makeJob(202, "run", "Ada"), ...withNewTop];
    await renderWith(withSecondTop);
    const anchorNodeAfter2 = latest.nodes.find((n) => n.row.kind === "task" && "job" in n.row && n.row.job.id === 115)!;
    const screenYAfter2 = latest.vp!.getTransform().y + anchorNodeAfter2.y * latest.vp!.getTransform().scale;
    expect(screenYAfter2).toBeCloseTo(screenYBefore, 1);
    expect(latest.pill).toEqual({ kind: "new-task", taskId: 202, who: "Ada" });

    // Click Show -> switches cleanly to current view, clears selection, clears pill, and frames task 202.
    await act(async () => {
      latest.focus.showCurrentWork();
    });
    await flushMicrotasks();
    expect(onClearSelection).toHaveBeenCalledTimes(1);
    expect(latest.focus.view).toBe("current");
    expect(latest.pill).toBeNull();
    const rect202 = latest.nodes.find((n) => n.row.kind === "task" && "job" in n.row && n.row.job.id === 202)!;
    expect(latest.vp!.isRectInView(rect202)).toBe(true);
  });

  it("detects off-screen arrivals in all four directions while zoomed/panned, clears on manual pan or finish, and Show glides from any corner", async () => {
    let latest!: Parameters<HarnessProps["onExpose"]>[0];
    viewportBox = { width: 400, height: 300, left: 10, top: 20 };

    const centerJob = makeJob(10, "run", "Lin");
    const baseRects = new Map<number, FocusLayoutNode>([
      [10, { x: 450, y: 450, width: 160, height: 90, row: { kind: "task", job: centerJob } }],
      [11, { x: 1000, y: 900, width: 160, height: 90, row: { kind: "task", job: makeJob(11, "run", "Hao") } }],
    ]);
    const initialJobs = [centerJob, makeJob(11, "run", "Hao")];

    const renderCustom = async (jobs: readonly Job[], rects: Map<number, FocusLayoutNode>, bottomInset = 0) => {
      await act(async () => {
        root.render(
          <Harness
            project={1}
            threadId={55}
            jobs={jobs}
            selectedTaskId={null}
            bottomInset={bottomInset}
            customRects={rects}
            onExpose={(api) => {
              latest = api;
            }}
          />,
        );
      });
      await flushMicrotasks();
    };

    await renderCustom(initialJobs, baseRects);

    // User zooms in (2x) and pans to center card 10 at (450, 450).
    await act(async () => {
      latest.vp!.zoomIn();
      latest.vp!.zoomIn();
      latest.vp!.zoomIn();
      getViewport().dispatchEvent(wheel({ deltaX: 500, deltaY: 500 }));
    });
    await flushMicrotasks();
    const zoomedScale = latest.vp!.getTransform().scale;
    expect(zoomedScale).toBeGreaterThan(1.4);

    // Arrival off LEFT edge (x = 12, y = 450)
    const leftJob = makeJob(21, "run", "Lefty");
    const rectsLeft = new Map(baseRects);
    rectsLeft.set(21, { x: 12, y: 450, width: 160, height: 90, row: { kind: "task", job: leftJob } });
    await renderCustom([...initialJobs, leftJob], rectsLeft);
    expect(latest.pill).toEqual({ kind: "new-task", taskId: 21, who: "Lefty" });

    // Click Show from zoomed-in 1.6x+ -> resets to readable scale and brings leftJob into view!
    await act(async () => {
      latest.focus.showCurrentWork();
    });
    await flushMicrotasks();
    expect(latest.pill).toBeNull();
    expect(latest.vp!.getTransform().scale).toBeLessThanOrEqual(1.25);
    expect(latest.vp!.isRectInView(rectsLeft.get(21)!)).toBe(true);

    // Mark exploring (e.g., user folded a group) and test arrival off RIGHT edge (x = 980, y = 450)
    await act(async () => {
      latest.focus.markExploring();
    });
    const rightJob = makeJob(22, "run", "Righty");
    const rectsRight = new Map(rectsLeft);
    rectsRight.set(22, { x: 980, y: 450, width: 160, height: 90, row: { kind: "task", job: rightJob } });
    await renderCustom([...initialJobs, leftJob, rightJob], rectsRight);
    expect(latest.pill).toEqual({ kind: "new-task", taskId: 22, who: "Righty" });

    // Manually pan right until rightJob is in view -> pill clears automatically!
    await act(async () => {
      getViewport().dispatchEvent(wheel({ deltaX: 950, deltaY: 0 }));
    });
    await flushMicrotasks();
    expect(latest.vp!.isRectInView(rectsRight.get(22)!)).toBe(true);
    expect(latest.pill).toBeNull();

    // Arrival off BOTTOM edge (y = 950), then task finishes before user clicks Show -> pill clears!
    const bottomJob = makeJob(23, "run", "Bottom");
    const rectsBottom = new Map(rectsRight);
    rectsBottom.set(23, { x: 980, y: 950, width: 160, height: 90, row: { kind: "task", job: bottomJob } });
    await renderCustom([...initialJobs, leftJob, rightJob, bottomJob], rectsBottom);
    expect(latest.pill).toEqual({ kind: "new-task", taskId: 23, who: "Bottom" });

    const finishedBottom = makeJob(23, "done", "Bottom");
    await renderCustom([...initialJobs, leftJob, rightJob, finishedBottom], rectsBottom);
    expect(latest.pill).toBeNull();
  });

  it("shows Back to work while browsing history away from open tasks, reveals selected card above bottomInset, and supports revealTask", async () => {
    let latest!: Parameters<HarnessProps["onExpose"]>[0];
    const done20 = Array.from({ length: 20 }, (_, i) => makeJob(10 + i, "done", "Lin"));
    const openWork = makeJob(99, "ask", "Milo", [29]);
    const jobs = [...done20, openWork];

    const renderWith = async (selectedTaskId: number | null, bottomInset = 0) => {
      await act(async () => {
        root.render(
          <Harness
            project={1}
            threadId={88}
            jobs={jobs}
            selectedTaskId={selectedTaskId}
            bottomInset={bottomInset}
            onExpose={(api) => {
              latest = api;
            }}
          />,
        );
      });
      await flushMicrotasks();
    };

    await renderWith(null, 0);
    expect(latest.focus.view).toBe("current");
    expect(latest.pill).toBeNull();

    // Open history via toggleHistory -> open task 99 is at the bottom of 21 cards (off-screen) -> Back to work pill shows.
    await act(async () => {
      latest.focus.toggleHistory();
    });
    await flushMicrotasks();
    expect(latest.focus.view).toBe("history");
    expect(latest.pill).toEqual({ kind: "back-to-work" });

    // Scroll down to open task 99 -> Back to work clears because active work is visible.
    await act(async () => {
      getViewport().dispatchEvent(wheel({ deltaY: 2000 }));
    });
    await flushMicrotasks();
    expect(latest.pill).toBeNull();

    // Scroll back up to top -> Back to work reappears -> clicking showCurrentWork returns to current view.
    await act(async () => {
      getViewport().dispatchEvent(wheel({ deltaY: -2000 }));
    });
    await flushMicrotasks();
    expect(latest.pill).toEqual({ kind: "back-to-work" });

    await act(async () => {
      latest.focus.showCurrentWork();
    });
    await flushMicrotasks();
    expect(latest.focus.view).toBe("current");
    expect(latest.pill).toBeNull();

    // Selecting a card that would be occluded by bottomInset reveals it above bottomInset without fighting later manual pan.
    await renderWith(99, 140);
    const rect99 = latest.nodes.find((n) => n.row.kind === "task" && "job" in n.row && n.row.job.id === 99)!;
    const trAfterSelect = latest.vp!.getTransform();
    expect(trAfterSelect.y + (rect99.y + rect99.height) * trAfterSelect.scale).toBeLessThanOrEqual(320 - 140);

    // revealTask on a hidden finished card (#10) switches to history and brings it into view.
    await act(async () => {
      latest.focus.revealTask(10, { openHistoryIfHidden: true });
    });
    await flushMicrotasks();
    expect(latest.focus.view).toBe("history");
    const rect10 = latest.nodes.find((n) => n.row.kind === "task" && "job" in n.row && n.row.job.id === 10)!;
    expect(latest.vp!.isRectInView(rect10)).toBe(true);
  });

  it("preserves zoom and reading state across container resizes without hijacking the reader", async () => {
    let latest!: Parameters<HarnessProps["onExpose"]>[0];
    const done20 = Array.from({ length: 20 }, (_, i) => makeJob(10 + i, "done", "Lin"));

    await act(async () => {
      root.render(
        <Harness
          project={1}
          threadId={90}
          jobs={done20}
          selectedTaskId={null}
          onExpose={(api) => {
            latest = api;
          }}
        />,
      );
    });
    await flushMicrotasks();

    await act(async () => {
      latest.vp!.zoomIn();
      getViewport().dispatchEvent(wheel({ deltaY: 300 }));
    });
    await flushMicrotasks();
    const scaleBeforeResize = latest.vp!.getTransform().scale;

    viewportBox = { width: 590, height: 420, left: 10, top: 20 };
    await act(async () => {
      for (const obs of activeObservers) obs.trigger();
    });
    await flushMicrotasks();
    expect(latest.vp!.getTransform().scale).toBeCloseTo(scaleBeforeResize, 4);

    // After resizing, user is still marked exploring so a live arrival does not hijack them.
    await act(async () => {
      root.render(
        <Harness
          project={1}
          threadId={90}
          jobs={[makeJob(900, "run", "Milo"), ...done20]}
          selectedTaskId={null}
          onExpose={(api) => {
            latest = api;
          }}
        />,
      );
    });
    await flushMicrotasks();
    expect(latest.focus.view).toBe("history");
    expect(latest.vp!.getTransform().scale).toBeCloseTo(scaleBeforeResize, 4);
  });
});
