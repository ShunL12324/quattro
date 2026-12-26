import { expect, it } from "vitest";

import { short } from "./text";

const measure = (t: string) => t.length * 7;

it("shows a text whole, as its first phrase, or as many words as fit", () => {
  expect(short("Search feels slow", 200, 1, measure)).toBe("Search feels slow");
  expect(short("Search feels slow: it takes 640 ms on a phone", 130, 1, measure)).toBe("Search feels slow");
  expect(short("One mail when a parcel is late, not three", 130, 1, measure)).toBe("One mail when a…");
  expect(short("The 3D view, new from the ground up", 210, 1, measure)).toBe("The 3D view, new from the…");
  expect(short("src/features/checkout/CheckoutForm.tsx", 130, 1, measure)).toBe("src/features/chec…");
});

it("measures no more of a long message than has room", () => {
  const cost = (text: string) => {
    let n = 0;
    short(text, 300, 4, (t) => (n++, measure(t)));
    return n;
  };
  const words = "which of the two do you want before the pictures are made again ";
  expect(cost(words.repeat(100))).toBe(cost(words.repeat(10)));
  expect(cost("x".repeat(6000))).toBeLessThan(50);
});
