import { beforeEach, describe, expect, it } from "vitest";

import { clearDraft, postDraftKey, readDraft, replyDraftKey, startDraftKey, writeDraft } from "./drafts.ts";
import { formatRoute, getRoute, navigate, openPost, openProject, parseRoute } from "./route.ts";

describe("route", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    navigate({ page: "empty" }, { replace: true });
  });

  it("parses and formats project, post, and comment routes", () => {
    expect(parseRoute("/")).toEqual({ page: "empty" });
    expect(parseRoute("/3")).toEqual({ page: "home", project: 3 });
    expect(parseRoute("/3/112")).toEqual({ page: "post", project: 3, postN: 112, comment: null });
    expect(parseRoute("/3/112", "#c42")).toEqual({ page: "post", project: 3, postN: 112, comment: 42 });
    expect(parseRoute("/abc/12")).toEqual({ page: "empty" });

    expect(formatRoute({ page: "empty" })).toBe("/");
    expect(formatRoute({ page: "home", project: 3 })).toBe("/3");
    expect(formatRoute({ page: "post", project: 3, postN: 112, comment: null })).toBe("/3/112");
    expect(formatRoute({ page: "post", project: 3, postN: 112, comment: 42 })).toBe("/3/112#c42");
  });

  it("navigates and updates location", () => {
    openProject(1);
    expect(getRoute()).toEqual({ page: "home", project: 1 });
    expect(window.location.pathname).toBe("/1");

    openPost(1, 112, 9);
    expect(getRoute()).toEqual({ page: "post", project: 1, postN: 112, comment: 9 });
    expect(window.location.pathname).toBe("/1/112");
    expect(window.location.hash).toBe("#c9");
  });
});

describe("drafts", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists and clears drafts per scope and parent", () => {
    const start = startDraftKey(1);
    const post = postDraftKey(12);
    const reply = replyDraftKey(12, 34);

    writeDraft(start, "New post draft");
    writeDraft(post, "End reply draft");
    writeDraft(reply, "Nested reply draft");

    expect(readDraft(start)).toBe("New post draft");
    expect(readDraft(post)).toBe("End reply draft");
    expect(readDraft(reply)).toBe("Nested reply draft");

    clearDraft(reply);
    expect(readDraft(reply)).toBe("");
    expect(readDraft(post)).toBe("End reply draft");
  });
});
