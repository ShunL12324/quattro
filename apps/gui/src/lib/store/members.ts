import { errorText, type Member, type Run } from "../api";
import { loadGroup } from "./conversations";
import { liveKey, readMembers, withRun } from "./merge";
import { fail, failReading, set, state } from "./state";

let retrySeq = 0;

/** Asks the daemon to retry a failed or stopped member, keeping the retrying state until the new
 *  turn starts or ends (also while the turn stays queued). */
export async function retryMember(
  groupId: number,
  name: string,
  opts?: { messageId?: number; runId?: number; cardId?: number },
) {
  const { api } = state;
  if (!api) return;
  const key = liveKey(groupId, name);
  const token = ++retrySeq;
  set((s) => ({
    retrying: {
      ...s.retrying,
      [key]: { messageId: opts?.messageId, runId: opts?.runId, cardId: opts?.cardId, accepted: false, token },
    },
  }));
  try {
    const member = await api.memberAction(groupId, name, "retry");
    if (state.api !== api) return;
    set((s) => {
      const entry = s.retrying[key];
      if (!entry || entry.token !== token) return {};
      if (member?.status && member.status !== "idle") {
        const { [key]: _gone, ...retrying } = s.retrying;
        return { retrying };
      }
      return { retrying: { ...s.retrying, [key]: { ...entry, accepted: true } } };
    });
  } catch (e) {
    set((s) => {
      if (s.retrying[key]?.token !== token) return {};
      const { [key]: _gone, ...retrying } = s.retrying;
      return { retrying };
    });
    fail(errorText(e));
  }
}

/** A running turn read from the daemon (the member list opening before any run event came). */
export function liveRun(run: Run) {
  set((s) => {
    const key = liveKey(run.group_id, run.member);
    if (run.status === "running" && s.retrying[key]) {
      const { [key]: _done, ...retrying } = s.retrying;
      return { liveRuns: withRun(s.liveRuns, run), retrying };
    }
    return { liveRuns: withRun(s.liveRuns, run) };
  });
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

/** Puts the members read of these threads in place. What changed while they were read (since `before`) is newer and stays. */
function placeMembers(ids: number[], read: Member[], before: Record<number, Member[]>) {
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

/** Reads who is where in a project. */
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
  if (state.api === api) placeMembers(ids, read, before);
}

/** Reads the members of these threads. One that cannot be read says so when it is opened. */
export async function loadMembers(ids: number[]) {
  const { api } = state;
  if (!api) return;
  await Promise.all(
    ids.map(async (id) => {
      const before = state.members;
      const read = await api.members(id).catch(() => null);
      if (read && state.api === api) placeMembers([id], read, before);
    }),
  );
}

/** A member's window with a run's log open: the one named, or its newest. */
export function showMemberLog(name: string, run: number | "latest" = "latest", group = state.active) {
  openMember(name, group);
  set({ runToOpen: run });
}

export function runShown() {
  set({ runToOpen: null });
}
