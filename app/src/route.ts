// Address as state: `/<project id>/<post n>#c<comment id>`, plus `/<project id>` for project home
// and `/` when no project is selected yet. Uses History API so Back/Forward work natively.
import { type Id } from "@quattro/contract";
import { useSyncExternalStore } from "react";

export type Route =
  { page: "empty" } | { page: "home"; project: Id } | { page: "post"; project: Id; postN: number; comment: Id | null };

const positiveInt = (s: string | undefined): number | null => {
  if (!s || !/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export function parseRoute(pathname: string, hash = ""): Route {
  const parts = pathname.split("/").filter(Boolean);
  const project = positiveInt(parts[0]);
  if (project === null) return { page: "empty" };
  const postN = positiveInt(parts[1]);
  if (postN === null) return { page: "home", project };
  const m = /^#?c(\d+)$/.exec(hash);
  const comment = m ? positiveInt(m[1]) : null;
  return { page: "post", project, postN, comment };
}

export function formatRoute(route: Route): string {
  if (route.page === "empty") return "/";
  if (route.page === "home") return `/${route.project}`;
  return `/${route.project}/${route.postN}${route.comment !== null ? `#c${route.comment}` : ""}`;
}

function sameRoute(a: Route, b: Route): boolean {
  if (a.page !== b.page) return false;
  if (a.page === "empty") return true;
  if (a.page === "home" && b.page === "home") return a.project === b.project;
  if (a.page === "post" && b.page === "post") {
    return a.project === b.project && a.postN === b.postN && a.comment === b.comment;
  }
  return false;
}

const listeners = new Set<() => void>();
let current: Route =
  typeof window !== "undefined" ? parseRoute(window.location.pathname, window.location.hash) : { page: "empty" };

function syncFromLocation() {
  if (typeof window === "undefined") return;
  const next = parseRoute(window.location.pathname, window.location.hash);
  if (sameRoute(current, next)) return;
  current = next;
  for (const fn of listeners) fn();
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", syncFromLocation);
  window.addEventListener("hashchange", syncFromLocation);
}

export function getRoute(): Route {
  return current;
}

export function subscribeRoute(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function navigate(route: Route, options?: { replace?: boolean }): void {
  const url = formatRoute(route);
  if (typeof window !== "undefined") {
    const curUrl = `${window.location.pathname}${window.location.hash}`;
    if (curUrl !== url) {
      if (options?.replace) window.history.replaceState(null, "", url);
      else window.history.pushState(null, "", url);
    }
  }
  if (!sameRoute(current, route)) {
    current = route;
    for (const fn of listeners) fn();
  }
}

export function openProject(project: Id, options?: { replace?: boolean }): void {
  navigate({ page: "home", project }, options);
}

export function openPost(project: Id, postN: number, comment: Id | null = null, options?: { replace?: boolean }): void {
  navigate({ page: "post", project, postN, comment }, options);
}

export function goBack(): void {
  if (typeof window !== "undefined") window.history.back();
}

export function goForward(): void {
  if (typeof window !== "undefined") window.history.forward();
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribeRoute, getRoute, getRoute);
}
