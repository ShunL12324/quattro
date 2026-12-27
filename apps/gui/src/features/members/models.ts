// Model lists per engine, from the daemon (GET /api/engines/{engine}/models). The app keeps the
// last lists in localStorage, fetches all engines at launch and refreshes them quietly, so a
// picker never waits once the app has seen the engine. A paired computer's group lists that
// computer's engines and models (its members run there), read through the proxy when first needed.
import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

import { type Api, type Engine, ENGINES, type EngineStatus, errorText, type ModelInfo } from "../../lib/api";
import { useStore } from "../../lib/store";
interface ModelState {
  models: ModelInfo[];
  loading: boolean;
  error: string;
}
const REFRESH_MS = 30 * 60 * 1000;
/** The computer the members being set up run on: null = this one, else a paired one's id. */
export const MachineContext = createContext<number | null>(null);

const cacheKey = (host: number | null, engine: Engine) =>
  host === null ? `quattro.models.${engine}` : `quattro.models.h${host}.${engine}`;

function modelList(host: number | null, engine: Engine) {
  const cached: ModelInfo[] = (() => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(cacheKey(host, engine)) ?? "[]");
      return Array.isArray(parsed) ? (parsed as ModelInfo[]) : [];
    } catch {
      return [];
    }
  })();
  let state: ModelState = { models: cached, loading: !cached.length, error: "" };
  let latest: Promise<ModelInfo[]> | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: ModelState) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load(fetchModels: () => Promise<ModelInfo[]>, refresh = false) {
      if (latest && !refresh) return;
      const request = (latest = fetchModels());
      // with a cached list a background refresh is silent; an explicit reload clears any prior error
      if (refresh || !state.models.length) publish({ ...state, loading: !state.models.length, error: "" });
      request.then(
        (models) => {
          if (request !== latest) return;
          localStorage.setItem(cacheKey(host, engine), JSON.stringify(models));
          publish({ models, loading: false, error: "" });
        },
        (e) => {
          if (request !== latest) return;
          latest = undefined;
          publish({ models: state.models, loading: false, error: refresh || !state.models.length ? errorText(e) : "" });
        },
      );
    },
  };
}
const lists = new Map<string, ReturnType<typeof modelList>>();
function listOf(host: number | null, engine: Engine) {
  const key = `${host}:${engine}`;
  let list = lists.get(key);
  if (!list) lists.set(key, (list = modelList(host, engine)));
  return list;
}

// which engines can run on each computer; an engine that is not installed is neither fetched nor
// offered as if it were
const status = new Map<number | null, EngineStatus[]>();
const statusLoaded = new Map<number | null, string>();
const statusPending = new Map<number | null, { key: string; seq: number; req: Promise<void> }>();
const statusSeq = new Map<number | null, number>();
const statusListeners = new Set<() => void>();
const apiIds = new WeakMap<Api, number>();
let nextApiId = 1;
const apiId = (api: Api) => {
  let id = apiIds.get(api);
  if (!id) apiIds.set(api, (id = nextApiId++));
  return id;
};
const NO_STATUS: EngineStatus[] = [];

async function loadStatus(api: Api, host: number | null = null, key?: string) {
  if (key !== undefined) {
    const pending = statusPending.get(host);
    if (pending?.key === key) return pending.req;
  }
  const seq = (statusSeq.get(host) ?? 0) + 1;
  statusSeq.set(host, seq);
  const req = (async () => {
    try {
      const list = await api.engines(host);
      if (statusSeq.get(host) !== seq) return;
      status.set(host, list);
      if (key !== undefined) statusLoaded.set(host, key);
      statusListeners.forEach((l) => l());
    } catch {
      // Leave statusLoaded unset so a later mount or host reconnect retries.
    } finally {
      if (statusPending.get(host)?.seq === seq) statusPending.delete(host);
    }
  })();
  if (key !== undefined) statusPending.set(host, { key, seq, req });
  return req;
}

export function useEngineStatus(): EngineStatus[] {
  const host = useContext(MachineContext);
  const api = useStore((s) => s.api);
  const hostState = useStore((s) => (host === null ? "online" : (s.hosts.find((h) => h.id === host)?.state ?? null)));
  const hostSince = useStore((s) => (host === null ? "" : (s.hosts.find((h) => h.id === host)?.since ?? "")));
  useEffect(() => {
    // this computer's is loaded at launch (prefetchModels); a paired one's when first needed,
    // and again after a failed attempt or when that computer comes back online
    if (!api || host === null) return;
    if (hostState !== null && hostState !== "online") {
      statusLoaded.delete(host);
      return;
    }
    const key = `${apiId(api)}:${hostState ?? ""}:${hostSince}`;
    if (statusLoaded.get(host) !== key) void loadStatus(api, host, key);
  }, [api, host, hostState, hostSince]);
  return useSyncExternalStore(
    (l) => {
      statusListeners.add(l);
      return () => statusListeners.delete(l);
    },
    () => status.get(host) ?? NO_STATUS,
  );
}

/** The engine a new member starts on: the first its machine can run (Claude Code until that is known). */
export function useDefaultEngine(): Engine {
  const st = useEngineStatus();
  return ENGINES.find(([id]) => st.find((x) => x.id === id)?.available)?.[0] ?? "claude";
}

/** Asks again which engines run on this computer and the models of those that do (an engine's
 * launch command changed). */
export async function reloadEngines(api: Api) {
  await loadStatus(api);
  for (const [e] of ENGINES)
    if (status.get(null)?.find((x) => x.id === e)?.available) listOf(null, e).load(() => api.models(e), true);
}

/** Fetches every installed engine's models now and every REFRESH_MS; returns the stop function. */
export function prefetchModels(api: Api) {
  const all = async (refresh: boolean) => {
    await loadStatus(api);
    for (const [e] of ENGINES) {
      const s = status.get(null)?.find((x) => x.id === e);
      // unknown yet (first start): ask once; known broken: skip (the daemon remembers why)
      if (s?.available) listOf(null, e).load(() => api.models(e), refresh);
      else if (!s?.error) listOf(null, e).load(() => api.models(e), false);
    }
    // the probes just started report their outcome a little later
    clearTimeout(again);
    again = window.setTimeout(() => void loadStatus(api), 5000);
  };
  let again: number | undefined;
  void all(true);
  const timer = window.setInterval(() => void all(true), REFRESH_MS);
  return () => {
    clearInterval(timer);
    clearTimeout(again);
  };
}

export function useModels(engine: Engine) {
  const api = useStore((s) => s.api)!;
  const host = useContext(MachineContext);
  const list = listOf(host, engine);
  const state = useSyncExternalStore(list.subscribe, list.snapshot);
  useEffect(() => {
    list.load(() => api.models(engine, false, host));
  }, [api, engine, host, list]);
  return { ...state, refresh: () => list.load(() => api.models(engine, true, host), true) };
}

export { effortLabel } from "../../lib/format";
