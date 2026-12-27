// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Api } from "../../lib/api";
import { actions, getState } from "../../lib/store";
import { Composer } from "./Composer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../design", () => ({
  Icon: ({ name }: { name: string }) => <span className={name === "send" ? "mv" : undefined} data-icon={name} />,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  Object.assign(getState(), {
    api: {} as Api,
    connected: true,
    groups: [{ id: 1, name: "Quattro", cwd: "/repo" }],
    drafts: { 1: { text: "hello", files: [] } },
    replyTo: {},
    messages: { 1: [] },
    asks: { 1: [] },
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("handles send-arrow animation cancellation without an unhandled rejection", async () => {
  const sendSpy = vi.spyOn(actions, "send").mockResolvedValue(undefined);
  let rejectFinished!: (err: unknown) => void;
  const finished = new Promise<Animation>((_resolve, reject) => {
    rejectFinished = reject;
  });
  const animateMock = vi.fn(() => ({ finished }) as unknown as Animation);

  interface RejectionEmitter {
    on: (event: "unhandledRejection", fn: (reason: unknown) => void) => void;
    off: (event: "unhandledRejection", fn: (reason: unknown) => void) => void;
  }
  const nodeProcess = (globalThis as { process?: RejectionEmitter }).process;
  expect(nodeProcess).toBeDefined();

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  nodeProcess?.on("unhandledRejection", onUnhandled);
  try {
    act(() => {
      root.render(<Composer groupId={1} members={[]} cards={[]} forms={{}} notice={null} />);
    });
    const sendButton = host.querySelector<HTMLButtonElement>("button.send")!;
    const arrow = sendButton.querySelector<HTMLElement>(".mv")!;
    arrow.animate = animateMock;

    await act(async () => {
      sendButton.click();
    });
    expect(sendSpy).toHaveBeenCalledWith(1, "hello", []);
    expect(animateMock).toHaveBeenCalledTimes(1);

    rejectFinished(new DOMException("animation aborted", "AbortError"));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(unhandled).toEqual([]);
  } finally {
    nodeProcess?.off("unhandledRejection", onUnhandled);
  }
});
