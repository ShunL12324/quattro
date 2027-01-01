import { expect, it } from "vitest";

import { type Group, type Member, type Message, remoteKey } from "./api";
import { repairKind } from "./engineError";
import { repairsOf } from "./repairs";

it("knows what only the boss can repair by the daemon's own words", () => {
  expect(repairKind("starting claude (is Claude Code installed and on PATH?)")).toBe("missing");
  expect(repairKind("agy session/new: Authentication required")).toBe("signIn");
  expect(repairKind("Not logged in · Please run /login")).toBe("signIn");
  expect(repairKind("codex: not logged in. Run `codex login` first.")).toBe("signIn");
  expect(repairKind("Not signed in. Run agy login in a terminal.")).toBe("signIn");
  expect(repairKind("unexpected status 401 Unauthorized: url: https://example.com")).toBe("signIn");
  expect(repairKind("You've hit your usage limit · resets 3pm")).toBe("usage");
  expect(repairKind("self-signed certificate in certificate chain")).toBe("certificate");
  for (const other of ["API Error: 502", "Connection refused", "", "starting the build failed"])
    expect(repairKind(other)).toBeUndefined();
});

const SIGNED_OUT = "agy session/new: Authentication required";
const group = (id: number, failed: string[], rest: Partial<Group> = {}) => ({ id, name: "", failed, ...rest }) as Group;
const member = (name: string, rest: Partial<Member> = {}) =>
  ({ name, engine: "agy", status: "error", activity: SIGNED_OUT, ...rest }) as Member;
const of = (groups: Group[], members: Record<number, Member[]>, rest: object = {}) =>
  repairsOf({ groups, members, messages: {}, retrying: {}, ...rest }).map((r) => [
    r.kind,
    r.engine,
    r.stopped.map((x) => `${x.g.id}:${x.m.name}`),
  ]);

it("is one thing to repair for one sign-in, and another for another engine, fault or computer", () => {
  const away = remoteKey(3, 9);
  expect(
    of([group(2, ["a"]), group(3, ["a", "b", "c"]), group(away, ["a"])], {
      2: [member("a")],
      3: [member("a"), member("b", { engine: "codex" }), member("c", { activity: "usage limit reached" })],
      [away]: [member("a")],
    }),
  ).toEqual([
    ["signIn", "agy", ["2:a", "3:a"]],
    ["signIn", "codex", ["3:b"]],
    ["usage", "agy", ["3:c"]],
    ["signIn", "agy", [`${away}:a`]],
  ]);
});

it("leaves out what Quattro tries again itself, what is tried right now, and closed threads", () => {
  const open = group(2, ["a"]);
  expect(of([open], { 2: [member("a", { retry: { n: 1, of: 5, at: "" } })] })).toEqual([]);
  expect(of([open], { 2: [member("a", { activity: "API Error: 502" })] })).toEqual([]);
  expect(of([open], { 2: [member("a")] }, { retrying: { "2:a": { token: 1, accepted: true } } })).toEqual([]);
  expect(of([group(2, ["a"], { closed_at: "2027-01-01T08:00:00Z" })], { 2: [member("a")] })).toEqual([]);
  const gaveUp = {
    id: 1,
    kind: "system",
    text: "",
    meta: { code: "turn_failed", params: { member: "a", tries: 5 } },
  } as unknown as Message;
  expect(of([open], { 2: [member("a")] }, { messages: { 2: [gaveUp] } })).toEqual([]);
});
