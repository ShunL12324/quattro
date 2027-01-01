// Thread actions (fork, jump to origin, rename, close/reopen).
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { ApiError, errorText, type Group } from "../lib/api";
import { goTo } from "../lib/focus";
import { plain } from "../lib/format";
import { actions, getState, useStore } from "../lib/store";
import { threadTitle } from "../lib/threads";
import { type Action } from "../ui/Actions";
import { confirmAction } from "../ui/confirmAction";

/** What `thread_unfinished` says is still open in a thread. */
interface Unfinished {
  asks?: { text: string }[];
  cards?: { id: number; title: string }[];
  at_work?: string[];
}

/** Marks a thread as done, after asking when something in it is not. */
async function closeThread(g: Group, t: TFunction<["app", "common"]>) {
  const api = getState().api;
  try {
    await api?.closeThread(g.id, true);
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== "thread_unfinished") throw e;
    const { asks = [], cards = [], at_work = [] } = e.params as Unfinished;
    const list = (items: string[]) => items.join(t("common:listSeparator"));
    const lines = [
      asks.length > 0 && t("threads.unfinished.asks", { list: list(asks.map((a) => plain(a.text))) }),
      cards.length > 0 && t("threads.unfinished.cards", { list: list(cards.map((c) => `#${c.id} ${c.title}`)) }),
      at_work.length > 0 && t("threads.unfinished.atWork", { list: list(at_work) }),
      t("threads.unfinished.then"),
    ].filter((line) => line !== false);
    const sure = await confirmAction({
      title: t("threads.unfinished.title", { thread: threadTitle(g) }),
      body: lines.map((line) => (
        <span key={line} className="confirm-line">
          {line}
        </span>
      )),
      action: t("threads.unfinished.close"),
    });
    if (sure) await api?.closeThread(g.id, true, true);
  }
}

/** What can be done with a thread (main has none of it: it stays, and is called main). */
export function useThreadActions(g: Group | undefined, rename: () => void): Action[] {
  const { t } = useTranslation(["app", "common"]);
  const from = useStore((s) => s.groups.find((x) => x.id === g?.origin?.thread)?.id);
  if (!g || g.project === undefined || g.draft) return [];
  const run = (what: Promise<unknown> | undefined) => void what?.catch((e: unknown) => actions.fail(errorText(e)));
  const fork: Action = {
    id: "fork",
    label: t("threads.fork"),
    icon: "branch",
    key: "B",
    onSelect: () => actions.fork(g.id),
  };
  const origin: Action[] =
    from !== undefined
      ? [
          {
            id: "origin",
            label: g.origin!.message !== null ? t("threads.toOrigin") : t("threads.toOriginChat"),
            icon: "arrow-right",
            onSelect: () => void goTo(from, g.origin!.message),
          },
        ]
      : [];
  if (g.closed_at)
    return [
      ...origin,
      fork,
      ...(g.merged_into != null
        ? []
        : [
            {
              id: "reopen",
              label: t("threads.reopen"),
              icon: "restore",
              onSelect: () => run(getState().api?.closeThread(g.id, false)),
            },
          ]),
    ];
  return [
    ...origin,
    fork,
    { id: "rename", label: t("threads.rename"), icon: "edit", key: "F2", onSelect: rename },
    { id: "close", label: t("threads.close"), icon: "done", onSelect: () => run(closeThread(g, t)) },
  ];
}
