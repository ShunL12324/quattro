import { type Api, errorText } from "../api";
import { mainOf } from "../threads";
import { groupChanges } from "./selectors";
import { fail, set, state } from "./state";

/** Whether the open chat is of this project. */
export const inProject = (project: number) => state.active !== null && mainOf(state.groups, state.active) === project;

// Ignore out-of-order responses when a later open, turn completion or folder change starts a refresh.
const changesRequests = new Map<number, symbol>();
export async function refreshChanges(chat: number, fresh = true) {
  const api = state.api;
  const id = mainOf(state.groups, chat);
  const cwd = state.groups.find((g) => g.id === id)?.cwd;
  if (!api || !cwd) return;
  const token = Symbol();
  changesRequests.set(id, token);
  const current = () =>
    changesRequests.get(id) === token && state.api === api && state.groups.find((g) => g.id === id)?.cwd === cwd;
  const save = ({ roots, roots_hidden = 0, partial = false }: Awaited<ReturnType<Api["changes"]>>) => {
    if (current()) set((s) => ({ changes: { ...s.changes, [id]: { cwd, roots, hidden: roots_hidden, partial } } }));
  };
  try {
    let result = await api.changes(id, fresh && !!groupChanges(state, id));
    if (!current()) return;
    save(result);
    if (result.stale) {
      result = await api.changes(id, true);
      if (!current()) return;
      save(result);
    }
  } catch (e) {
    if (!current()) return;
    // with nothing whole to show, the list itself says it and offers to read again
    const before = groupChanges(state, id);
    if (before && !before.partial && inProject(id)) fail(errorText(e));
    const kept = before ?? { cwd, roots: [], hidden: 0, partial: true };
    set((s) => ({ changes: { ...s.changes, [id]: { ...kept, error: e } } }));
  } finally {
    if (changesRequests.get(id) === token) changesRequests.delete(id);
  }
}

/** Reads a project's changes again, after that failed. */
export const readChanges = (project: number) => refreshChanges(project);
