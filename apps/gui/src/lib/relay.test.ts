// The app writes computers in addresses as the daemon does (crates/quattro/src/remote/relay.rs, slug).
import { describe, expect, it } from "vitest";

import { slug } from "./relay";

describe("slug", () => {
  it("matches the daemon's addresses", () => {
    expect(slug("Shun’s MacBook Pro")).toBe("shuns-macbook-pro");
    expect(slug("SHUN-NUC")).toBe("shun-nuc");
    expect(slug("  my  pc!! ")).toBe("my-pc");
    // i18n-ignore: a computer name in a test, not text the app shows
    expect(slug("书房电脑")).toBe("书房电脑");
  });
});
