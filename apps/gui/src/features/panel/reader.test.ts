// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { clearReaderEntry, getReaderState, setReaderEntry, setReaderHost } from "./reader";

describe("reader coordinator", () => {
  it("tracks host and active entry and ignores stale clear calls", () => {
    const host = document.createElement("div");
    setReaderHost(host);
    expect(getReaderState().host).toBe(host);

    setReaderEntry({ id: "a", back: "Tasks", onBack: () => {} });
    expect(getReaderState().entry?.id).toBe("a");

    setReaderEntry({ id: "b", back: "Files", onBack: () => {} });
    expect(getReaderState().entry?.id).toBe("b");

    // Clearing an older entry must not drop the currently active entry.
    clearReaderEntry("a");
    expect(getReaderState().entry?.id).toBe("b");

    clearReaderEntry("b");
    expect(getReaderState().entry).toBeNull();

    setReaderHost(null);
    expect(getReaderState().host).toBeNull();
  });
});
