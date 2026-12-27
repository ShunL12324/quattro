// The turns behind messages (`Message.run_id`): each read once from the daemon when its row nears the
// view and kept for the session. A turn still running reads the store's live run instead (its run
// events), and is read again once it has ended.
import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";

import { type Api, ApiError, groupRef, type Run } from "../../lib/api";
import { liveKey, useStore } from "../../lib/store";

/** Per `group:run`: the run, or null when the daemon has none to give (an older daemon, a removed run). */
const cache = new Map<string, Run | null>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Only 404/410 means the run truly does not exist (removed or older daemon); anything else may be transient. */
const isGone = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 410);

function load(api: Api, groupId: number, runId: number) {
  const key = `${groupId}:${runId}`;
  if (pending.has(key)) return;
  pending.add(key);
  api
    .run(groupId, runId)
    .then(
      (run) => {
        cache.set(key, run);
        listeners.forEach((l) => l());
      },
      (e) => {
        if (!isGone(e)) return;
        cache.set(key, null);
        listeners.forEach((l) => l());
      },
    )
    .finally(() => {
      pending.delete(key);
    });
}

/** A message's turn: live while it runs, read lazily (once `near`) otherwise; null until known. */
export function useRun(groupId: number, runId: number | null | undefined, member: string, near: boolean) {
  const api = useStore((s) => s.api);
  const online = useStore((s) => {
    if (s.connected === false) return false;
    const { host } = groupRef(groupId);
    if (host === null) return true;
    const state = s.hosts.find((h) => h.id === host)?.state;
    return state === undefined || state === "online";
  });
  const live = useStore((s) => {
    const run = s.liveRuns[liveKey(groupId, member)];
    return runId && run?.id === runId ? run : undefined;
  });
  const key = `${groupId}:${runId}`;
  const cached = useSyncExternalStore(subscribe, () => (runId ? cache.get(key) : null));
  // a turn read while it ran and no longer live has ended since: read it again
  const stale = !live && (cached === undefined || cached?.status === "running");
  useEffect(() => {
    if (api && online && runId && near && stale) load(api, groupId, runId);
  }, [api, online, groupId, runId, near, stale]);
  return live ?? cached ?? null;
}

/** One observer per scroller for every row waiting to near its view (a long chat has hundreds). */
const watchers = new WeakMap<Element, { io: IntersectionObserver; calls: Map<Element, () => void> }>();
function watchNear(root: Element, el: Element, near: () => void) {
  let w = watchers.get(root);
  if (!w) {
    const calls = new Map<Element, () => void>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) calls.get(e.target)?.();
      },
      { root, rootMargin: "100% 0px" },
    );
    watchers.set(root, (w = { io, calls }));
  }
  const { io, calls } = w;
  calls.set(el, near);
  io.observe(el);
  return () => {
    calls.delete(el);
    io.unobserve(el);
  };
}

/** Whether an element inside the conversation's scroller is within a screen of its view (once true, stays). */
export function useNear(ref: RefObject<Element | null>, enabled: boolean) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    const root = el?.closest(".history");
    if (!enabled || near || !el || !root) return;
    return watchNear(root, el, () => setNear(true));
  }, [ref, enabled, near]);
  return near;
}

/** The current time, every `every` ms (a second by default: a running turn's length) while `on`. */
export function useNow(on: boolean, every = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [on, every]);
  return now;
}
