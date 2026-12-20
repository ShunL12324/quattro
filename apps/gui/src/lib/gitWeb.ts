// Builds hosted GitHub / GitLab web URLs from the daemon's `web` and `pushed` fields (#card-854, #card-855).
import type { GraphRef, RepoWeb } from "./api";

const encodeRef = (name: string) => name.split("/").map(encodeURIComponent).join("/");

/** Hosted branch tree page, or null when the repo has no supported host, is detached HEAD, or is unpushed. */
export function branchWebUrl(web: RepoWeb | undefined, branch: string | undefined, pushed?: boolean): string | null {
  if (!web || !pushed || !branch || branch === "HEAD") return null;
  const base = web.base.replace(/\/+$/, "");
  const path = encodeRef(branch);
  return web.kind === "gitlab" ? `${base}/-/tree/${path}` : `${base}/tree/${path}`;
}

/** Hosted commit page, or null when the repo has no supported host. */
export function commitWebUrl(web: RepoWeb | undefined, sha: string | undefined): string | null {
  if (!web || !sha) return null;
  const base = web.base.replace(/\/+$/, "");
  const encoded = encodeURIComponent(sha);
  return web.kind === "gitlab" ? `${base}/-/commit/${encoded}` : `${base}/commit/${encoded}`;
}

/** Hosted tag page, or null when the repo has no supported host. */
export function tagWebUrl(web: RepoWeb | undefined, tag: string | undefined): string | null {
  if (!web || !tag) return null;
  const base = web.base.replace(/\/+$/, "");
  const path = encodeRef(tag);
  return web.kind === "gitlab" ? `${base}/-/tags/${path}` : `${base}/releases/tag/${path}`;
}

/** Hosted page for a commit graph ref chip: local branches only when pushed; remote branches strip
 *  `<remote>/`; tags always link when `web` is set; detached HEAD never links. */
export function refWebUrl(web: RepoWeb | undefined, ref: GraphRef): string | null {
  if (!web) return null;
  if (ref.kind === "branch") return branchWebUrl(web, ref.name, ref.pushed);
  if (ref.kind === "remote") {
    const slash = ref.name.indexOf("/");
    const branch = slash > 0 ? ref.name.slice(slash + 1) : "";
    return branch ? branchWebUrl(web, branch, true) : null;
  }
  if (ref.kind === "tag") return tagWebUrl(web, ref.name);
  return null;
}

/** Display form of a web URL for tooltips: host + path without the scheme. */
export function webUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return url.replace(/^https?:\/\//i, "");
  }
}

/** Human-facing host name for context menu labels ("GitHub" / "GitLab"). */
export function webHostName(web: RepoWeb): string {
  return web.kind === "gitlab" ? "GitLab" : "GitHub";
}
