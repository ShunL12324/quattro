import { groupRef, type Schedule } from "../api";
import { set, state } from "./state";

let refreshSeq = 0;

/** Reads scheduled wake-ups from this computer and every online paired computer. */
export async function refreshSchedules() {
  const { api, hosts } = state;
  if (!api) return;
  const seq = ++refreshSeq;
  const onlineHosts = hosts.filter((h) => h.state === "online");
  const [own, ...remote] = await Promise.all([
    api.wakeups(null).catch(() => null),
    ...onlineHosts.map((h) => api.wakeups(h.id).catch(() => null)),
  ]);
  if (api !== state.api || seq !== refreshSeq) return;
  const localList = own ?? state.schedules.filter((s) => groupRef(s.group_id).host === null);
  const remoteByHost = new Map<number, Schedule[]>();
  onlineHosts.forEach((h, i) => {
    const page = remote[i];
    if (page !== null) remoteByHost.set(h.id, page);
  });
  const activeHostIds = new Set(state.hosts.map((h) => h.id));
  const keptRemote = state.schedules.filter((s) => {
    const { host } = groupRef(s.group_id);
    return host !== null && activeHostIds.has(host) && !remoteByHost.has(host);
  });
  set({
    schedules: [...localList, ...keptRemote, ...Array.from(remoteByHost.values()).flat()],
    schedulesLoaded: true,
  });
}

/** Stops a scheduled wake-up or repeating schedule; throws on API failure so the caller can show it. */
export async function stopSchedule(groupId: number, id: number) {
  const { api } = state;
  if (!api) return;
  await api.cancelWakeup(groupId, id);
  if (api !== state.api) return;
  set((s) => ({
    schedules: s.schedules.filter((w) => !(w.group_id === groupId && w.id === id)),
  }));
  void refreshSchedules();
}

export function openSchedules() {
  set({ schedulesOpen: true, member: null, taskDetail: null });
  void refreshSchedules();
}

export function closeSchedules() {
  set({ schedulesOpen: false });
}
