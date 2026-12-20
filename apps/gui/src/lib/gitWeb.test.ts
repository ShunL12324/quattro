import { describe, expect, it } from "vitest";

import type { RepoWeb } from "./api";
import { branchWebUrl, commitWebUrl, refWebUrl, tagWebUrl, webHostName, webUrlLabel } from "./gitWeb";

const gh: RepoWeb = { kind: "github", base: "https://github.com/o/r" };
const gl: RepoWeb = { kind: "gitlab", base: "https://gitlab.com/group/sub/r" };

describe("git web URL builders", () => {
  it("builds GitHub and GitLab branch, commit, and tag URLs", () => {
    expect(branchWebUrl(gh, "master", true)).toBe("https://github.com/o/r/tree/master");
    expect(branchWebUrl(gh, "q/855-git#links", true)).toBe("https://github.com/o/r/tree/q/855-git%23links");
    expect(branchWebUrl(gl, "feat/links", true)).toBe("https://gitlab.com/group/sub/r/-/tree/feat/links");

    expect(commitWebUrl(gh, "06650c1abc")).toBe("https://github.com/o/r/commit/06650c1abc");
    expect(commitWebUrl(gl, "06650c1abc")).toBe("https://gitlab.com/group/sub/r/-/commit/06650c1abc");

    expect(tagWebUrl(gh, "v0.1.72")).toBe("https://github.com/o/r/releases/tag/v0.1.72");
    expect(tagWebUrl(gl, "v0.1.72")).toBe("https://gitlab.com/group/sub/r/-/tags/v0.1.72");
  });

  it("omits links when remote is unsupported, branch is unpushed, or HEAD is detached", () => {
    expect(branchWebUrl(undefined, "master", true)).toBeNull();
    expect(branchWebUrl(gh, "local-only", false)).toBeNull();
    expect(branchWebUrl(gh, "local-only")).toBeNull();
    expect(branchWebUrl(gh, "HEAD", true)).toBeNull();
    expect(commitWebUrl(undefined, "06650c1")).toBeNull();
    expect(tagWebUrl(undefined, "v0.1.72")).toBeNull();
  });

  it("resolves graph ref chips by kind and pushed state", () => {
    expect(refWebUrl(gh, { kind: "branch", name: "main", pushed: true })).toBe("https://github.com/o/r/tree/main");
    expect(refWebUrl(gh, { kind: "branch", name: "local", pushed: false })).toBeNull();
    expect(refWebUrl(gh, { kind: "remote", name: "origin/q/855-links" })).toBe(
      "https://github.com/o/r/tree/q/855-links",
    );
    expect(refWebUrl(gh, { kind: "remote", name: "origin/HEAD" })).toBeNull();
    expect(refWebUrl(gh, { kind: "tag", name: "v0.1.72" })).toBe("https://github.com/o/r/releases/tag/v0.1.72");
    expect(refWebUrl(gh, { kind: "head", name: "HEAD", head: true })).toBeNull();
    expect(refWebUrl(undefined, { kind: "tag", name: "v0.1.72" })).toBeNull();
  });

  it("formats tooltips as host + path and exposes host display names", () => {
    expect(webUrlLabel("https://github.com/o/r/commit/06650c1")).toBe("github.com/o/r/commit/06650c1");
    expect(webUrlLabel("http://gitlab.corp:8080/team/r/-/tree/main")).toBe("gitlab.corp:8080/team/r/-/tree/main");
    expect(webHostName(gh)).toBe("GitHub");
    expect(webHostName(gl)).toBe("GitLab");
  });
});
