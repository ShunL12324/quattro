import { type Api, errorText, type RemoteHostStatus } from "../api";
import { batched } from "../batch";
import { followAppLanguage, syncImLang } from "../im";
import { groupReads } from "./conversations";
import { applyEvent } from "./events";
import { rememberTails } from "./history";
import { reload } from "./projects";
import { refreshSchedules } from "./schedules";
import { fail, getState, set, state, together } from "./state";

export function start(api: Api) {
  rememberTails();
  set({
    api,
    changes: {},
    connected: null,
    error: null,
    liveRuns: {},
    retrying: {},
    schedules: [],
    schedulesLoaded: false,
  });
  followAppLanguage(getState);
  const refresh = () => {
    void reload().catch((e) => fail(errorText(e)));
    void refreshSchedules();
    // a daemon that started handing over before this connection (the app asked it at launch)
    void api.health().then(
      (h) => api === state.api && set({ draining: !!h.draining, waitsFor: h.waits_for ?? [] }),
      () => undefined,
    );
    void api.paused().then(
      (pause) => api === state.api && set({ pause }),
      () => undefined,
    );
    // remote control: this computer as host, and the computers it uses
    void api.remoteHost().then(
      (remoteHost) => api === state.api && set({ remoteHost }),
      () => undefined,
    );
    // the engines' allowances (an older daemon has none)
    void api.quota().then(
      (list) => api === state.api && set({ quota: Object.fromEntries(list.map((q) => [q.engine, q])) }),
      () => undefined,
    );
    // the IM channels, and the app's language for what they say
    void api.im().then(
      (im) => {
        if (api !== state.api) return;
        set({ im });
        syncImLang(api, state.im);
      },
      () => undefined,
    );
  };
  const close = api.events(
    batched((events) => together(() => events.forEach(applyEvent))),
    (connected) => {
      const reconnect = connected && state.connected === false;
      if (reconnect) {
        rememberTails();
        groupReads.delete(api);
      }
      // A final run event may have been missed. Open logs must read the latest status again.
      set({ connected, ...(reconnect && { liveRuns: {}, retrying: {}, runSeq: state.runSeq + 1 }) });
      if (reconnect) refresh();
    },
  );
  refresh();
  return close;
}

/** Reads which usage scripts are set (an older daemon knows of none). */
export async function loadUsageSettings() {
  const usageSettings = await state.api?.usageSettings().catch(() => null);
  if (usageSettings) set({ usageSettings });
}

/** This computer's remote control as the daemon just answered (its event follows). */
export function remoteHost(remoteHost: RemoteHostStatus) {
  set({ remoteHost });
}

export const switchNow = () => state.api?.switchNow().catch((e) => fail(errorText(e)));

/** Ends the pause of a project or of everything on this computer (null). */
export async function goOn(project: number | null) {
  const { api } = state;
  if (!api) return;
  try {
    const pause = await api.goOn(project);
    if (api === state.api) set({ pause });
  } catch (e) {
    fail(errorText(e));
  }
}
