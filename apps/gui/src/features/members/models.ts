// Model lists per engine, from the daemon (GET /api/engines/{engine}/models). The app keeps the
// last lists in localStorage, fetches all engines at launch and refreshes them quietly, so a
// picker never waits once the app has seen the engine.
import { useEffect, useSyncExternalStore } from "react";

import { type Api, type Engine, ENGINES, type EngineStatus, type ModelInfo } from "../../lib/api";
import { EFFORT_CN } from "../../lib/format";
import { useStore } from "../../lib/store";
type ModelState = { models: ModelInfo[]; loading: boolean; error: string };
const REFRESH_MS = 30 * 60 * 1000;
const cacheKey = (engine: Engine) => `quattro.models.${engine}`;

function modelList(engine: Engine) {
  const cached: ModelInfo[] = (() => {
    try {
      return JSON.parse(localStorage.getItem(cacheKey(engine)) ?? "[]");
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
      // with a cached list the refresh is silent; only an empty picker shows "loading"
      if (!state.models.length) publish({ ...state, loading: true, error: "" });
      request.then(
        (models) => {
          if (request !== latest) return;
          localStorage.setItem(cacheKey(engine), JSON.stringify(models));
          publish({ models, loading: false, error: "" });
        },
        (e) => {
          if (request !== latest) return;
          latest = undefined;
          publish({ models: state.models, loading: false, error: state.models.length ? "" : String(e.message) });
        },
      );
    },
  };
}
const lists = { claude: modelList("claude"), codex: modelList("codex"), agy: modelList("agy") };

/** Fetches every engine's models now and every REFRESH_MS; returns the stop function. */
// which engines can run here; an engine that is not installed is neither fetched nor offered as if it were
let status: EngineStatus[] = [];
const statusListeners = new Set<() => void>();
async function loadStatus(api: Api) {
  status = await api.engines().catch(() => status);
  statusListeners.forEach((l) => l());
}
export function useEngineStatus(): EngineStatus[] {
  return useSyncExternalStore(
    (l) => {
      statusListeners.add(l);
      return () => statusListeners.delete(l);
    },
    () => status,
  );
}

/** The engine a new member starts on: the first this machine can run (Claude Code until that is known). */
export function useDefaultEngine(): Engine {
  const st = useEngineStatus();
  return ENGINES.find(([id]) => st.find((x) => x.id === id)?.available)?.[0] ?? "claude";
}

/** Fetches every installed engine's models now and every REFRESH_MS; returns the stop function. */
export function prefetchModels(api: Api) {
  const all = async (refresh: boolean) => {
    await loadStatus(api);
    for (const [e] of ENGINES) {
      const s = status.find((x) => x.id === e);
      // unknown yet (first start): ask once; known broken: skip (the daemon remembers why)
      if (s?.available) lists[e].load(() => api.models(e), refresh);
      else if (!s?.error) lists[e].load(() => api.models(e), false);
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
  const list = lists[engine];
  const state = useSyncExternalStore(list.subscribe, list.snapshot);
  useEffect(() => {
    list.load(() => api.models(engine));
  }, [api, engine, list]);
  return { ...state, refresh: () => list.load(() => api.models(engine, true), true) };
}

export const effortLabel = (e: string) => EFFORT_CN[e] ?? e;
