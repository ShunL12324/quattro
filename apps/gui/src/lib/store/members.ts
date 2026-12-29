import { errorText, type Member, type Run } from "../api";
import { loadGroup } from "./conversations";
import { readMembers, withRun } from "./merge";
import { failReading, set, state } from "./state";

/** A running turn read from the daemon (the member list opening before any run event came). */
export function liveRun(run: Run) {
  set((s) => ({ liveRuns: withRun(s.liveRuns, run) }));
}

/** Opens a member's window over what is shown; `group`: the thread it is meant in (the open one). */
export function openMember(name: string, group = state.active) {
  if (group === null) return;
  set({ member: { name, group }, runToOpen: null });
  // a thread not opened yet: who is in it is still to be read
  if (!state.members[group]) loadGroup(group, true).catch((e) => failReading(group, errorText(e)));
}

export function closeMember() {
  set({ member: null, runToOpen: null });
}

/** Reads who is where in a project. What changed while that was read is newer and stays. */
export async function loadOffice(project: number) {
  const { api, members: before } = state;
  if (!api) return;
  const threads = state.groups.filter((g) => g.project === project && !g.closed_at && !g.draft).map((g) => g.id);
  const ids = [project, ...threads];
  let read: Member[];
  try {
    // (a paired computer with an older version has no office: thread by thread)
    read = await api.office(project).catch(async () => (await Promise.all(ids.map(api.members))).flat());
  } catch (e) {
    failReading(project, errorText(e));
    return;
  }
  if (state.api !== api) return;
  set((s) => ({
    members: {
      ...s.members,
      ...Object.fromEntries(
        ids.map((id) => {
          const [was, is] = [before[id] ?? [], s.members[id] ?? []];
          const list = read
            .filter((m) => m.group_id === id)
            .map((m) => {
              const known = is.find((x) => x.id === m.id);
              return known ? { ...known, ...m, tokens_total: m.tokens_total ?? known.tokens_total } : m;
            });
          return [id, list.length ? readMembers(list, was, is) : is];
        }),
      ),
    },
  }));
}

/** A member's window with a run's log open: the one named, or its newest. */
export function showMemberLog(name: string, run: number | "latest" = "latest", group = state.active) {
  openMember(name, group);
  set({ runToOpen: run });
}

export function runShown() {
  set({ runToOpen: null });
}
