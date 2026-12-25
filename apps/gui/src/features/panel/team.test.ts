import { expect, it } from "vitest";

import { type Member } from "../../lib/api";
import { teamOf } from "./team";

const at = (minute: number) => `2026-01-15T10:0${minute}:00Z`;
const free = (name: string) => ({ name, status: "idle" }) as Member;
const works = (name: string, minute: number) =>
  ({ name, status: "working", action: { kind: "think", since: at(minute) } }) as unknown as Member;
const waits = (name: string, kind: string, minute: number) =>
  ({ name, status: "idle", waiting: { kind, since: at(minute) } }) as unknown as Member;

it("lists everybody once, with the most urgent of what they do", () => {
  const team = teamOf([1, 2, 3, 4], {
    1: [free("nina"), free("omar"), free("mei"), free("bo")],
    2: [works("nina", 1), waits("omar", "check", 1), works("mei", 1)],
    3: [waits("nina", "check", 3), waits("omar", "boss", 0), works("mei", 2)],
    4: [free("nina")],
  });
  expect(team).toEqual({
    ask: [{ name: "omar", thread: 3, more: 1 }],
    stuck: [],
    work: [
      { name: "nina", thread: 2, more: 1 },
      { name: "mei", thread: 3, more: 1 },
    ],
    wait: [],
    free: ["bo"],
  });
});
