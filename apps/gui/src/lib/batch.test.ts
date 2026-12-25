import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DaemonEvent } from "./api";
import { batched } from "./batch";

const member = (id: number, step: number) =>
  ({ kind: "member", group_id: 1, member: { id, step } }) as unknown as DaemonEvent;
const message = { kind: "message", group_id: 1 } as unknown as DaemonEvent;

describe("live events put together", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("applies the first at once, then the newest of each member in rounds", () => {
    const got: DaemonEvent[] = [];
    const on = batched((events) => got.push(...events));
    on(member(1, 1));
    expect(got).toEqual([member(1, 1)]);
    on(member(1, 2));
    on(member(2, 1));
    on(member(1, 3));
    expect(got).toHaveLength(1);
    vi.advanceTimersByTime(400);
    expect(got.slice(1)).toEqual([member(1, 3), member(2, 1)]);
    vi.advanceTimersByTime(1000);
    expect(got).toHaveLength(3);
    on(member(2, 2));
    expect(got).toHaveLength(4);
  });

  it("takes what members say while working into the round, all of it", () => {
    const aside = (id: number) => ({ kind: "aside", group_id: 1, message: { id } }) as unknown as DaemonEvent;
    const got: DaemonEvent[] = [];
    const on = batched((events) => got.push(...events));
    on(aside(1));
    on(aside(2));
    on(member(1, 1));
    on(aside(3));
    expect(got).toEqual([aside(1)]);
    vi.advanceTimersByTime(400);
    expect(got).toEqual([aside(1), aside(2), member(1, 1), aside(3)]);
  });

  it("keeps the order of everything else", () => {
    const got: DaemonEvent[] = [];
    const on = batched((events) => got.push(...events));
    on(member(1, 1));
    on(member(1, 2));
    on(message);
    expect(got).toEqual([member(1, 1), member(1, 2), message]);
  });
});
