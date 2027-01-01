// @vitest-environment happy-dom
// What the list says about somebody who is held up, and where they stand in it: the same as on the map.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Member } from "../../lib/api";
import type { Read } from "../space/model";
import { shop } from "../space/scenes";
import { MembersTab } from "./MembersTab";

const store = vi.hoisted(() => ({
  state: {},
  loadOffice: vi.fn(async () => {}),
  loadProjectCards: vi.fn(async () => {}),
  retryMember: vi.fn(async () => {}),
}));
vi.mock("../../lib/store", async (load) => ({
  ...(await load<object>()),
  useStore: (select: (s: unknown) => unknown) => select(store.state),
  getState: () => store.state,
  useTeam: () => [],
  actions: {
    loadOffice: store.loadOffice,
    loadProjectCards: store.loadProjectCards,
    retryMember: store.retryMember,
  },
}));

const iconCalls = vi.hoisted(() =>
  vi.fn((name: string, opts?: { size?: number }) => `<svg data-icon="${name}" data-size="${opts?.size ?? ""}" />`),
);

beforeAll(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("QAvatars", { pulsePhase: () => 0 });
  vi.stubGlobal("QIcons", { icon: iconCalls });
  await initI18n("en");
});

function listed(active: number, read: Read = shop.read) {
  store.state = { ...read, connected: true, api: { runs: async () => [] }, quota: {}, member: null };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() => root.render(<MembersTab project={shop.project} active={active} />));
  const rows = [...host.querySelectorAll<HTMLElement>(".member")].map((row) => [
    row.dataset.who,
    row.dataset.need ?? "",
    row.querySelector(".member-why")?.textContent ?? "",
  ]);
  act(() => root.unmount());
  host.remove();
  return rows;
}
const why = "Blocked: The test server refuses the login since this morning";
/** Sam has a blocked task and waits, as the daemon says it, for something else. */
const sam = (over: object): Read => ({
  ...shop.read,
  members: {
    ...shop.read.members,
    4: shop.read.members[4].map((m) => (m.name === "sam" ? { ...m, ...over } : m)),
  },
});

it("says of somebody with a blocked task that it is blocked and why, not what a later one of theirs waits for", () => {
  const waiting = { kind: "card", what: "Measure again", card: 46, since: "2026-01-01T00:00:00Z" };
  for (const over of [{}, { waiting }, { waiting: null }])
    expect(listed(4, sam(over as object))[0]).toEqual(["sam", "stuck", why]);
});

it("counts who works as the thread list does, also somebody who asks the boss elsewhere, and the blocked", () => {
  const groups = shop.read.groups.map((g) => ({
    ...g,
    at_work: g.id === 4 ? ["sam", "lead"] : g.id === 5 ? ["lead"] : [],
  }));
  const counts = (active: number) => {
    store.state = { ...sam({}), groups, connected: true, api: { runs: async () => [] }, quota: {}, member: null };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(<MembersTab project={shop.project} active={active} />));
    const said = [...host.querySelectorAll(".team-counts > span")].map((x) => x.textContent);
    act(() => root.unmount());
    host.remove();
    return said;
  };
  expect(counts(shop.project).slice(0, 2)).toEqual(["2 working", "1 blocked"]);
  expect(counts(5)[0]).toBe("1 working");
});

it("marks who has asked the boss and works on, and still says what they do", () => {
  const ask = {
    id: 900,
    group_id: 4,
    sender: "sam",
    kind: "ask",
    text: "Flat fee?",
    created_at: "2026-01-01T00:00:00Z",
  };
  const read = sam({ status: "working", waiting: null });
  const row = (asks: object[]) => {
    store.state = {
      ...{ ...read, cards: {}, asks: { ...read.asks, 4: asks } },
      ...{ connected: true, api: { runs: async () => [] }, quota: {}, member: null },
    };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(<MembersTab project={shop.project} active={4} />));
    const el = host.querySelector<HTMLElement>('.member[data-who="sam"]')!;
    const said = [el.dataset.need, el.querySelector(".member-act")?.textContent, !!el.querySelector(".member-doing")];
    act(() => root.unmount());
    host.remove();
    return said;
  };
  expect(row([ask])).toEqual(["ask", "Question in chat", true]);
  expect(row([])).toEqual([undefined, undefined, true]);
});

it("reads the tasks of the project itself: nothing else may have shown them yet", () => {
  store.loadProjectCards.mockClear();
  listed(shop.project);
  expect(store.loadProjectCards).toHaveBeenCalledWith(shop.project);
});

it("says why a turn broke off in the link to it in the chat, without a second Retry", () => {
  const broke = { status: "error", waiting: null, activity: "The connection was lost" };
  const row = (activity: string) => {
    store.state = {
      ...sam({ ...broke, activity }),
      ...{ connected: true, api: { runs: async () => [] }, quota: {}, member: null },
    };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(<MembersTab project={shop.project} active={4} />));
    const el = host.querySelector<HTMLElement>('.member[data-who="sam"]')!;
    const said = [
      el.dataset.need,
      el.querySelector(".member-act .chat-link.bad")?.textContent,
      el.querySelector(".member-why")?.textContent,
    ];
    expect([...el.querySelectorAll("button")].some((b) => b.textContent === "Retry")).toBe(false);
    act(() => root.unmount());
    host.remove();
    return said;
  };
  expect(row("The connection was lost")).toEqual(["stuck", "Failed: The connection was lost", undefined]);
  expect(row("")).toEqual(["stuck", "Failed", undefined]);
  expect(row("Not logged in · Please run /login")[1]).toMatch(/ is not signed in$/);
});

it("shows Trying again without a link to the failure while a member is retrying (also when queued idle)", () => {
  const broke = sam({ status: "error", waiting: null, activity: "The connection was lost" });
  store.state = { ...broke, connected: true, api: { runs: async () => [] }, quota: {}, member: null, retrying: {} };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() => root.render(<MembersTab project={shop.project} active={4} />));
  expect(host.querySelector(".chat-link.bad")).not.toBeNull();

  // while retrying (even once status flips to idle while queued), Sam stays in the active list with Trying again
  const queued = sam({ status: "idle", waiting: null, activity: "" });
  store.state = {
    ...queued,
    connected: true,
    api: { runs: async () => [] },
    quota: {},
    member: null,
    retrying: { "4:sam": { accepted: true, token: 1 } },
  };
  act(() => root.render(<MembersTab project={shop.project} active={4} />));
  const samRow = host.querySelector<HTMLElement>('.member[data-who="sam"]')!;
  expect(samRow.querySelector(".member-why")?.textContent).toBe("Trying again");
  expect([...samRow.querySelectorAll(".chat-link")].filter((b) => !b.closest(".outgoing"))).toEqual([]);
  expect([...host.querySelectorAll(".team-counts > span")].map((x) => x.textContent)).not.toContain("1 failed");
  act(() => root.unmount());
  host.remove();
});

it("has the blocked right after who asks the boss, in the whole project too, and never at rest", () => {
  const rows = listed(shop.project, sam({ waiting: null }));
  expect(rows.slice(0, 2).map(([who, need]) => [who, need])).toEqual([
    ["lead", "ask"],
    ["sam", "stuck"],
  ]);
});

it("lists somebody once who sits in two threads, before the project's own list is read", () => {
  const read = { ...shop.read, members: { ...shop.read.members, [shop.project]: [] } };
  const twice = { ...shop.read.members[4][0], group_id: 5 };
  read.members[5] = [...(shop.read.members[5] ?? []).filter((m) => m.name !== twice.name), twice];
  const names = listed(shop.project, read).map(([who]) => who);
  expect(names).toContain(twice.name);
  expect(new Set(names).size).toBe(names.length);
});

it("marks the resting owner of the open thread", () => {
  const groups = shop.read.groups.map((g) => (g.id === 4 && g.work ? { ...g, work: { ...g.work, owner: "zoe" } } : g));
  const zoe = { ...shop.read.members[4][0], id: 999, name: "zoe", status: "idle", waiting: null } as Member;
  const read = { ...shop.read, groups, members: { ...shop.read.members, 4: [...shop.read.members[4], zoe] } };
  store.state = { ...read, connected: true, api: { runs: async () => [] }, quota: {}, member: null };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() => root.render(<MembersTab project={shop.project} active={4} />));
  act(() => host.querySelector<HTMLButtonElement>(".quiet-line")!.click());
  const marked = [...host.querySelectorAll<HTMLElement>('.resting[data-owner="true"]')];
  expect(marked.map((x) => x.textContent)).toEqual(["ZoeOwner"]);
  expect(host.querySelector(".team-part")?.textContent).toBe("In this thread");
  expect(host.querySelector(".team-others .quiet-line")?.textContent).toContain("Elsewhere in the project");
  act(() => root.unmount());
  host.remove();
});

it("shows a member waiting for an automatic retry in ordinary grey and leaves them out of failed counts", () => {
  const today = new Date();
  today.setHours(14, 35, 0, 0);
  const waiting = sam({
    status: "error",
    waiting: null,
    activity: "API Error: 502",
    retry: { n: 2, of: 5, at: today.toISOString() },
  });
  store.state = { ...waiting, connected: true, api: { runs: async () => [] }, quota: {}, member: null, retrying: {} };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() => root.render(<MembersTab project={shop.project} active={4} />));
  const row = host.querySelector<HTMLElement>('.member[data-who="sam"]')!;
  expect(row.dataset.need).toBeUndefined();
  expect(row.classList.contains("waiting")).toBe(true);
  const whyEl = row.querySelector<HTMLElement>(".member-why")!;
  expect(whyEl.textContent).toBe("Tries again at 14:35");
  expect(whyEl.classList.contains("alert")).toBe(false);
  expect(row.querySelector(".member-act")).toBeNull();
  expect([...host.querySelectorAll(".team-counts > span")].map((x) => x.textContent)).not.toContain("1 failed");
  act(() => root.unmount());
  host.remove();
});
