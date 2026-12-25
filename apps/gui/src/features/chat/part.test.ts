import { describe, expect, it } from "vitest";

import type { Message } from "../../lib/api";
import { messageOf, PART_STEP, partFrom, stepBack } from "./part";

/** Every third id, as a chat among others has them. */
const list = Array.from({ length: 2000 }, (_, i) => ({ id: 10 + 3 * i }) as Message);

describe("the part of a chat", () => {
  it("finds a message by id, and none for an id between two", () => {
    expect(messageOf(list, 10)).toBe(list[0]);
    expect(messageOf(list, 10 + 3 * 1999)).toBe(list[1999]);
    expect(messageOf(list, 11)).toBeUndefined();
    expect(messageOf(list, 99999)).toBeUndefined();
    expect(messageOf([], 1)).toBeUndefined();
  });

  it("starts at a message, or at the next one when that one is gone", () => {
    expect(partFrom(list, list[1700].id)[0]).toBe(list[1700]);
    expect(partFrom(list, list[1700].id - 1)[0]).toBe(list[1700]);
    expect(partFrom(list, 0)).toBe(list);
    expect(partFrom(list, list[0].id)).toBe(list);
  });

  it("is all of a list read anew, however old its messages", () => {
    expect(partFrom(list, 99999)).toBe(list);
  });

  it("goes back in steps until it is all", () => {
    const back = stepBack(list, list[1700].id);
    expect(back).toBe(list[1700 - PART_STEP].id);
    expect(stepBack(list, list[PART_STEP].id)).toBe(0);
    expect(stepBack(list, list[3].id)).toBe(0);
  });
});
