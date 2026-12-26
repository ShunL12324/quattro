// Where threads part: the way back to what a thread was split off, and under a message the threads split off it.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { goTo } from "../../lib/focus";
import { plain } from "../../lib/format";
import { useNewLook } from "../../lib/prefs";
import { useStore } from "../../lib/store";
import { threadTitle, toBossOf } from "../../lib/threads";
import { tip } from "../../ui/tooltip";

const useGroup = (id: number | undefined) => useStore((s) => s.groups.find((g) => g.id === id));

/** A new thread, before its first words: what it brings along, and what it is split off. */
export function NewThread({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["chat", "app"]);
  const origin = useGroup(groupId)?.origin;
  const from = useGroup(origin?.thread);
  const said = useStore((s) => s.messages[origin?.thread ?? 0]?.find((m) => m.id === origin?.message));
  const newLook = useNewLook();
  if ((!origin || !from) && newLook)
    return (
      <div className="new-thread">
        <h2>{t("newThread.ask")}</h2>
        <p>{t("newThread.how")}</p>
      </div>
    );
  if (!origin || !from)
    return (
      <div className="new-thread">
        <Icon name="chat" size={24} />
        <h2>{t("newThread.title")}</h2>
        <p>{t("newThread.body")}</p>
        <p>{t("newThread.begin")}</p>
      </div>
    );
  const thread = threadTitle(from);
  return (
    <div className="new-thread">
      <Icon name="branch" size={24} />
      <h2>{t("newThread.split", { thread })}</h2>
      {said && (
        <button type="button" className="fork-said" onClick={() => void goTo(from.id, said.id)}>
          <b>{said.sender === "boss" ? t("app:threads.you") : said.sender}</b>
          <span className="fill">{plain(said.text)}</span>
        </button>
      )}
      <p>
        {from.project === undefined
          ? t(newLook ? "newThread.fromHeadquarters" : "newThread.fromMain")
          : origin.message === null
            ? t("newThread.whole", { thread })
            : t("newThread.fromThread")}
      </p>
      <p>{t("newThread.begin")}</p>
    </div>
  );
}

/** Beside a thread's title: what it was split off, and the way back there. */
export function OriginLink({ groupId }: { groupId: number }) {
  const { t } = useTranslation("app");
  const g = useGroup(groupId);
  const from = useGroup(g?.origin?.thread);
  if (!g?.origin || !from || g.draft) return null;
  const { message } = g.origin;
  const thread = threadTitle(from);
  const label = message === null ? t("threads.split", { thread }) : t("threads.splitAt", { thread });
  return (
    <button
      type="button"
      className="origin-link"
      aria-label={label}
      {...tip(label)}
      onClick={() => void goTo(from.id, message)}
    >
      <Icon name="branch" size={14} />
      <span className="clip">{thread}</span>
    </button>
  );
}

/** The threads split off message `id`, each with how it stands; `except`: the one the message was moved to,
 *  which stands beside its time. */
export function Forks({ id, groupId, except }: { id: number; groupId: number; except?: number }) {
  const ids = useStore((s) =>
    s.groups
      .filter((g) => !g.draft && g.origin?.message === id && g.origin.thread === groupId && g.id !== except)
      .map((g) => g.id)
      .join(),
  );
  if (!ids) return null;
  return (
    <div className="forks">
      {ids.split(",").map((x) => (
        <Fork key={x} id={Number(x)} />
      ))}
    </div>
  );
}

function Fork({ id }: { id: number }) {
  const { t } = useTranslation(["app", "common"]);
  const g = useGroup(id);
  const newLook = useNewLook();
  const seen = useStore((s) => s.seen);
  if (!g) return null;
  const needs = !g.closed_at && (!!g.waiting || (newLook && !!toBossOf(g, seen)));
  const state = g.closed_at
    ? t("threads.closed")
    : needs
      ? t("threads.needs")
      : g.at_work?.length
        ? t("threads.atWork", { names: g.at_work.join(t("common:listSeparator")) })
        : t("threads.still");
  return (
    <button
      type="button"
      className={`fork-link${needs ? " needs" : ""}`}
      {...tip(g.result ?? (g.last_line ? plain(g.last_line.text) : ""))}
      onClick={() => void goTo(id)}
    >
      <Icon name={g.closed_at ? "done" : "branch"} size={14} />
      <span className="clip">{threadTitle(g)}</span>
      <small>{state}</small>
      <Icon name="chevron-right" size={12} />
    </button>
  );
}
