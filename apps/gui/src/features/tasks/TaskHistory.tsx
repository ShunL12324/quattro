// Task history sections: chat messages referencing the task and the unfolding usage and timestamps record.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import { type Card, type Message } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { fullTime, namedWhen, shownName } from "../../lib/format";
import { EMPTY, useStore } from "../../lib/store";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { relatedText } from "./stage";

const RELATED_SHOWN = 3;

/** Tokens in a few characters: 950, 12.3k, 1.25M. */
const amount = (n: number) =>
  n < 1000 ? String(n) : n < 999_950 ? `${+(n / 1e3).toFixed(1)}k` : `${+(n / 1e6).toFixed(2)}M`;

/** The messages that mention the card, newest first: from the loaded chat and the whole history. */
export function TaskRelated({
  card,
  messages,
  forms,
}: {
  card: Card;
  messages: Message[];
  forms: Record<string, string>;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const api = useStore((s) => s.api)!;
  const [all, setAll] = useState(false);
  const [found, setFound] = useState<Message[]>(EMPTY as Message[]);

  useEffect(() => {
    let live = true;
    api.messages(card.group_id, { card: card.id, limit: 1000 }).then(
      (list) => live && setFound(list),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, card.group_id, card.id]);

  const related = useMemo(() => {
    const re = new RegExp(`(^|[^\\w&/#])#(?:card-)?${card.id}\\b`);
    const byId = new Map([...found, ...messages].map((m) => [m.id, m]));
    return [...byId.values()]
      .filter((m) => m.text.split(/(```[\s\S]*?```|`[^`\n]*`)/g).some((part, i) => i % 2 === 0 && re.test(part)))
      .sort((a, b) => b.id - a.id);
  }, [found, messages, card.id]);

  const shown = all ? related : related.slice(0, RELATED_SHOWN);
  if (!related.length) return null;
  return (
    <section className="task-history">
      <h4>{t("related")}</h4>
      <div className="task-msgs">
        {shown.map((m) => (
          <button
            key={m.id}
            type="button"
            className="task-msg"
            onClick={() => {
              void goTo(card.group_id, m.id);
            }}
          >
            {m.kind !== "system" && <Avatar form={forms[m.sender]} seed={`${card.group_id}:${m.sender}`} size="sm" />}
            {m.kind !== "system" && <span className="task-msg-sender">{shownName(m.sender)}</span>}
            <span className="task-msg-text clip">{relatedText(m).slice(0, 160)}</span>
            <time dateTime={m.created_at} {...tip(fullTime(m.created_at))}>
              {namedWhen(m.created_at)}
            </time>
          </button>
        ))}
        {related.length > RELATED_SHOWN && (
          <button type="button" className="btn ghost mini task-related-more" onClick={() => setAll((v) => !v)}>
            {all ? t("relatedRecent") : t("relatedAll", { count: related.length })}
          </button>
        )}
      </div>
    </section>
  );
}

/** Unfolding task record: token usage summary and created/updated timestamps. */
export function TaskRecord({ card, done, dropped }: { card: Card; done: boolean; dropped: boolean }) {
  const { t } = useTranslation("tasks");
  const [recordOpen, setRecordOpen] = useState(false);
  const totalTokens = card.usage
    ? card.usage.input + card.usage.cache_read + card.usage.cache_write + card.usage.output
    : 0;

  return (
    <section className="task-history">
      <QuietLine open={recordOpen} onClick={() => setRecordOpen(!recordOpen)}>
        {t(card.usage ? "recordUsage" : "record")}
      </QuietLine>
      <Unfold open={recordOpen}>
        <div className="task-record">
          {card.usage && (
            <div className="task-usage" {...tip(t("usage.hint"))}>
              <span>
                {t("usage.runs", { count: card.usage.runs })} · {amount(totalTokens)} {t("usage.tokens")}
              </span>
              <small>
                {t("usage.parts", {
                  input: amount(card.usage.input),
                  cached: amount(card.usage.cache_read + card.usage.cache_write),
                  output: amount(card.usage.output),
                })}
              </small>
            </div>
          )}
          <small className="task-facts-line">
            {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- keyboard focus opens the full timestamp tooltip */}
            <span className="task-time" tabIndex={0} {...tip(fullTime(card.created_at))}>
              {t("facts.created")} {shownName(card.created_by)} {namedWhen(card.created_at)}
            </span>
            {" · "}
            {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- keyboard focus opens the full timestamp tooltip */}
            <span className="task-time" tabIndex={0} {...tip(fullTime(card.updated_at))}>
              {done && !dropped ? t("facts.finished") : t("facts.updated")} {namedWhen(card.updated_at)}
            </span>
          </small>
        </div>
      </Unfold>
    </section>
  );
}
