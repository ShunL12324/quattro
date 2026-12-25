// "Move to a thread": the menu that moves a message of the boss's to where it belongs.
import i18n from "../../i18n";
import { errorText, groupRef, type Message, sibling } from "../../lib/api";
import { actions, getState } from "../../lib/store";
import { arrange, projectOf, threadsOf, threadTasks, threadTitle } from "../../lib/threads";
import { type Action } from "../../ui/Actions";

/** Threads the menu offers: the first ones of the list's order. */
const OFFERED = 12;

/** Moves the message (one already moved comes back first); `thread` null: into a new one. */
export async function move(groupId: number, m: Message, thread: number | null) {
  const { api } = getState();
  if (!api) return;
  if (m.meta?.moved_to) await api.undoMove(groupId, m.id);
  await api.moveMessage(groupId, m.id, thread === null ? {} : { thread: groupRef(thread).id });
}

/** The project's other open threads, and a new one. */
export function moveTargets(groupId: number, m: Message): Action[] {
  const { groups } = getState();
  const here = groups.find((g) => g.id === groupId);
  if (!here) return [];
  const run = (thread: number | null) => () =>
    void move(groupId, m, thread).catch((e: unknown) => actions.fail(errorText(e)));
  const there = m.meta?.moved_to && sibling(groupId, m.meta.moved_to.thread);
  const open = threadsOf(groups, projectOf(here)).filter(
    (g) => !g.draft && !g.closed_at && g.id !== groupId && g.id !== there,
  );
  const byId = new Map(open.map((g) => [g.id, g]));
  const threads: Action[] = arrange(open)
    .slice(0, OFFERED)
    .map(({ id }) => ({ id: String(id), label: threadTitle(byId.get(id)!), icon: "chat", onSelect: run(id) }));
  return [
    ...threads,
    {
      id: "new",
      label: i18n.t("chat:move.new"),
      icon: "plus",
      separatorBefore: threads.length > 0,
      onSelect: run(null),
    },
  ];
}

/** The same in a message's own menu; nothing where it cannot be moved. */
export function moveAction(groupId: number, m: Message): Action[] {
  if (m.sender !== "boss" || !threadTasks(getState().groups, groupId)) return [];
  return [
    { id: "move", label: i18n.t("chat:move.to"), icon: "arrow-right", key: "M", children: moveTargets(groupId, m) },
  ];
}
