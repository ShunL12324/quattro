import type { Api, Group } from "../api";
import { countsAsUnread } from "../model/messages";
import { firstListed } from "../newResult";
import { groupReads, loadGroup, prepareGroup, select } from "./conversations";
import { reconcileGroups } from "./merge";
import { refreshSchedules } from "./schedules";
import { CACHED_VIEWS, saveClosings, set, state } from "./state";

/** Unread counts at most this far back (the rail shows 99+ beyond it). */
export const UNREAD_CAP = 100;
let reloadSeq = 0;

/** Counts each group's unread messages from others since the boss last saw it. */
async function countUnread(api: Api, groups: Group[], seq: number) {
  const from = state.seen;
  const pages = await Promise.all(
    groups.map(async (g) => {
      const seen = from[g.id] ?? 0;
      if ((g.last_message_id ?? 0) <= seen) return [];
      if (g.unread_ids) return g.unread_ids;
      const list = await api.messages(g.id, { after: seen, limit: UNREAD_CAP }).catch(() => undefined);
      return list?.filter(countsAsUnread).map((m) => m.id);
    }),
  );
  if (api !== state.api || seq !== reloadSeq) return;
  const present = new Set(state.groups.map((g) => g.id));
  const unread = { ...state.unread };
  groups.forEach((g, i) => {
    const ids = pages[i];
    if (!ids || !present.has(g.id)) return;
    const seen = state.seen[g.id] ?? 0;
    const pending = new Set(ids.filter((id) => id > seen));
    // A fallback page can also contain events received during either request. Count them once.
    const list = state.messages[g.id] ?? [];
    const after = Math.max(seen, g.last_message_id ?? 0);
    for (let j = list.length - 1; j >= 0 && list[j].id > after; j--) {
      const m = list[j];
      if (countsAsUnread(m)) pending.add(m.id);
    }
    unread[g.id] = Math.min(UNREAD_CAP, pending.size);
  });
  set({ unread });
}

export async function reload() {
  const { api, groups: before, hosts: previousHosts } = state;
  if (!api) return;
  const seq = ++reloadSeq;
  const [own, hosts] = await Promise.all([api.groups(null, UNREAD_CAP), api.remoteHosts().catch(() => state.hosts)]);
  if (api !== state.api || seq !== reloadSeq) return;
  // a paired computer's groups: fresh while it is online, else the ones already shown
  const remote = await Promise.all(
    hosts.map((h) =>
      h.state === "online" ? api.groups(h.id, UNREAD_CAP).catch(() => undefined) : Promise.resolve(undefined),
    ),
  );
  if (api !== state.api || seq !== reloadSeq) return;
  groupReads.delete(api);
  const currentHosts = state.hosts === previousHosts ? hosts : state.hosts;
  const read = [...own];
  const paired = currentHosts.flatMap((h) => {
    const page = remote[hosts.findIndex((host) => host.id === h.id)];
    if (page) read.push(...page);
    return page ?? state.groups.filter((g) => g.host === h.id && !g.draft);
  });
  const groups = reconcileGroups([...own, ...paired], before, state.groups);
  // A group may have disappeared while its removal event could not reach this window.
  const present = new Set(groups.map((g) => g.id));
  const remaining = (counts: Record<number, number>) =>
    Object.fromEntries(Object.entries(counts).filter(([id]) => present.has(Number(id))));
  const firstLoad = !state.groupsLoaded;
  const listedHosts = hosts.filter((_, i) => remote[i]).map((h) => h.id);
  saveClosings(firstListed(state.closings, read, [0, ...listedHosts]));
  const current = state.active;
  const active = groups.some((g) => g.id === current) ? current : (groups[0]?.id ?? null);
  set({
    hosts: currentHosts,
    groups,
    groupsLoaded: true,
    attention: remaining(state.attention),
    unread: remaining(state.unread),
  });
  void countUnread(api, read, seq);
  void refreshSchedules();
  if (active === null) set({ active: null, member: null, place: null });
  else if (active === current) await loadGroup(active);
  else await select(active);

  // Fill spare view slots one local conversation at a time after the initial paint.
  if (firstLoad) {
    const candidates = own
      .filter((g) => g.id !== active && g.last_message_id)
      .sort((a, b) => b.last_message_id! - a.last_message_id!)
      .slice(0, CACHED_VIEWS - 1);
    const prepareNext = () => {
      const next = candidates.shift();
      if (!next || state.api !== api || state.connected === false || document.hidden) return;
      const prepare = () => {
        if (state.api !== api || state.connected === false || document.hidden) return;
        if (state.groups.some((g) => g.id === next.id)) void prepareGroup(next.id).then(prepareNext);
        else prepareNext();
      };
      if (typeof requestIdleCallback === "function") requestIdleCallback(prepare, { timeout: 150 });
      else setTimeout(prepare, 0);
    };
    prepareNext();
  }
}
