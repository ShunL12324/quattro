import { describe, expect, it } from "vitest";

import { formsFor } from "./helpers";

const names = "lead mira otto kai iris rex \u5c0f\u96e8 tess june remy theo lumen kite wanda".split(" ");
const team = (figures: (string | undefined)[] = []) =>
  names.map((name, i) => ({ id: i + 1, group_id: 1, name, is_lead: i === 0, figure: figures[i] }));

describe("who has which figure", () => {
  // (the daemon's own test, store/figures.rs, has this list too: it took over these faces)
  it("chooses them as the daemon does, for a daemon that keeps none", () => {
    expect(Object.values(formsFor(team())).join(" ")).toBe(
      "lin dawei fang tao jun xiaoyu mei bo rui chen hao yan rui tao",
    );
  });

  it("shows the ones the daemon keeps, and chooses a free one for a figure it does not know", () => {
    const kept = names.map((_, i) => (i === 0 ? "lin" : i < 4 ? ["mei", "bo", "tao"][i - 1] : "bo"));
    expect(formsFor(team(kept)).kai).toBe("tao");
    expect(["mei", "bo", "tao"]).not.toContain(formsFor(team(["lin", "mei", "bo", "tao", "somebody-new"])).iris);
  });
});
