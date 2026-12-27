// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Group, Member } from "../../lib/api";
import { memberWindowKey, renamed } from "../../lib/rename";
import { MemberWindow } from "./MemberWindow";

const { api, actions, state } = vi.hoisted(() => {
  const api = {
    runs: vi.fn(() => Promise.resolve([])),
    runLogTail: vi.fn(() => Promise.resolve({ text: "", before: 0, end: 0 })),
    configure: vi.fn(() => Promise.resolve({})),
  };
  const actions = { fail: vi.fn(), closeMember: vi.fn(), runShown: vi.fn(), openCard: vi.fn() };
  return {
    api,
    actions,
    state: {} as {
      api: typeof api;
      active: number;
      groups: Group[];
      members: Record<number, Member[]>;
      messages: Record<number, never[]>;
      asks: Record<number, never[]>;
      cards: Record<number, never[]>;
      liveRuns: Record<string, never>;
      member: { name: string; group: number } | null;
      runSeq: number;
      runToOpen: null;
    },
  };
});

vi.mock("../../design", () => ({ Icon: () => null, Avatar: () => null, EngineMark: () => null }));
vi.mock("../../design/motion", () => ({ reduced: () => true }));
vi.mock("./setup", () => ({
  EnginePicker: () => null,
  ModelPicker: () => null,
  EffortPicker: () => null,
}));
vi.mock("./FigurePicker", () => ({ FigurePicker: () => null }));
vi.mock("../../lib/store", async (original) => ({
  ...(await original<object>()),
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  getState: () => state,
  actions,
}));

beforeAll(() => initI18n("en"));

let root: Root;
let host: HTMLElement;

const makeMember = (id: number, name: string, title: string): Member =>
  ({
    id,
    group_id: 2,
    name,
    title,
    role: "Worker",
    engine: "claude",
    model: null,
    effort: null,
    instructions: "",
    is_lead: false,
    session_id: null,
    status: "idle",
    activity: "",
    cursor: 0,
    created_at: "2026-12-26T00:00:00Z",
  }) as Member;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  Object.assign(state, {
    api,
    active: 2,
    groups: [{ id: 2, name: "Shop" } as Group],
    members: { 2: [makeMember(5, "rex", "Mail"), makeMember(6, "kai", "Ops")] },
    messages: {},
    asks: {},
    cards: {},
    liveRuns: {},
    member: { name: "rex", group: 2 },
    runSeq: 0,
    runToOpen: null,
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

const renderWindow = () => {
  const m = state.member!;
  const key = memberWindowKey(m, state.members[m.group]);
  return act(async () => {
    root.render(<MemberWindow key={key} groupId={m.group} name={m.name} />);
  });
};

const setInput = (input: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

it("keeps Settings open and preserves text being typed in Job title across a delayed rename, then remounts when switching people", async () => {
  let resolveRename!: (value: object) => void;
  api.configure.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveRename = resolve;
      }),
  );

  await renderWindow();

  // Open Settings section
  const setupToggle = document.querySelector<HTMLButtonElement>(".profile-setup-head")!;
  await act(async () => {
    setupToggle.click();
  });
  expect(setupToggle.getAttribute("aria-expanded")).toBe("true");

  const inputs = [...document.querySelectorAll<HTMLInputElement>(".profile-pair input")];
  const [nameInput, titleInput] = inputs;
  expect(nameInput.value).toBe("rex");
  expect(titleInput.value).toBe("Mail");

  // Edit Name and blur it (Tab into Job title) while rename save is still in flight
  await act(async () => {
    nameInput.focus();
    setInput(nameInput, "fox");
    nameInput.blur();
    titleInput.focus();
    setInput(titleInput, "Backend");
  });
  expect(api.configure).toHaveBeenCalledWith(2, "rex", { name: "fox" });
  expect(document.activeElement).toBe(titleInput);
  expect(titleInput.value).toBe("Backend");

  // Rename event arrives while the user is still typing in Job title
  Object.assign(state, renamed(state, 2, "rex", "fox"));
  await act(async () => {
    resolveRename({});
  });
  await renderWindow();

  // MemberWindow stayed mounted: Settings stays open, Job title keeps focus and typed text
  const setupAfter = document.querySelector<HTMLButtonElement>(".profile-setup-head")!;
  const [nameAfter, titleAfter] = [...document.querySelectorAll<HTMLInputElement>(".profile-pair input")];
  expect(setupAfter.getAttribute("aria-expanded")).toBe("true");
  expect(nameAfter.value).toBe("fox");
  expect(titleAfter).toBe(titleInput);
  expect(document.activeElement).toBe(titleAfter);
  expect(titleAfter.value).toBe("Backend");

  // Finishing the Job title edit saves against the new name
  await act(async () => {
    titleAfter.blur();
  });
  expect(api.configure).toHaveBeenLastCalledWith(2, "fox", { title: "Backend" });

  // Switching to another member remounts cleanly (Settings folds shut, fields show the other person)
  state.member = { name: "kai", group: 2 };
  await renderWindow();
  const kaiToggle = document.querySelector<HTMLButtonElement>(".profile-setup-head")!;
  expect(kaiToggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector(".profile-name-row h2")?.textContent).toBe("Kai");
  await act(async () => {
    kaiToggle.click();
  });
  const [kaiName, kaiTitle] = [...document.querySelectorAll<HTMLInputElement>(".profile-pair input")];
  expect(kaiName.value).toBe("kai");
  expect(kaiTitle.value).toBe("Ops");
});
