import { expect, it } from "vitest";

import { initI18n } from "../i18n";
import type { Card, Group, Member, Message, Run } from "./api";
import { besideName, nameAndTitle } from "./format";
import { memberWindowKey, renamed } from "./rename";

it("a renamed member keeps its place in its chat, and only there", () => {
  const msg = (id: number, sender: string, mentions: string[]) =>
    ({ id, sender, mentions, text: "@opus hi" }) as unknown as Message;
  const s = {
    groups: [
      { id: 1, at_work: ["opus"], last_line: { who: "opus", text: "x" }, work: { owner: "kai", holders: ["opus"] } },
      { id: 2, at_work: ["opus"] },
    ] as unknown as Group[],
    members: { 1: [{ id: 5, name: "opus" }], 2: [{ id: 6, name: "opus" }] } as unknown as Record<number, Member[]>,
    messages: { 1: [msg(1, "opus", []), msg(2, "boss", ["kai", "opus"])] },
    asks: {},
    cards: { 1: [{ id: 3, assignee: "opus", created_by: "lead" }] as Card[] },
    liveRuns: {
      "1:opus": { group_id: 1, member: "opus" },
      "2:opus": { group_id: 2, member: "opus" },
    } as unknown as Record<string, Run>,
    member: { name: "opus", group: 1 },
  };
  const now = { ...s, ...renamed(s, 1, "opus", "noa") };
  expect(now.messages[1].map((m) => [m.sender, m.mentions, m.text])).toEqual([
    ["noa", [], "@opus hi"],
    ["boss", ["kai", "noa"], "@opus hi"],
  ]);
  expect([now.members[1][0].name, now.members[2][0].name]).toEqual(["noa", "opus"]);
  expect([now.cards[1][0].assignee, now.cards[1][0].created_by, now.member?.name]).toEqual(["noa", "lead", "noa"]);
  expect(Object.keys(now.liveRuns).sort()).toEqual(["1:noa", "2:opus"]);
  expect(now.groups[0].work).toEqual({ owner: "kai", holders: ["noa"] });
  expect([now.groups[0].at_work, now.groups[0].last_line?.who, now.groups[1].at_work]).toEqual([
    ["noa"],
    "noa",
    ["opus"],
  ]);
  expect(memberWindowKey(now.member!, now.members[1])).toBe(memberWindowKey(s.member, s.members[1]));
  expect(memberWindowKey({ name: "opus", group: 2 }, now.members[2])).not.toBe(
    memberWindowKey(now.member!, now.members[1]),
  );
});

it("shows the title or a localised lead label, falling back to the role for older members", async () => {
  await initI18n("en");
  const kai = { name: "kai", role: "Rust daemon", is_lead: false };
  expect([nameAndTitle({ ...kai, title: "Backend" }), besideName({ ...kai, title: "Backend" })]).toEqual([
    "Kai · Backend",
    "· Backend",
  ]);
  expect(besideName({ ...kai, is_lead: true })).toBe("· Lead");
  expect([nameAndTitle(kai), besideName(kai)]).toEqual(["Kai", "Rust daemon"]);
});
