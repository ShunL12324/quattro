// A card's detail in the 任务 tab (design: `taskDetail` in design/js/pages/board.js): who has it and
// its stage, the description, its subtasks, how it hangs together with other cards, what its turns
// used, the messages that mention it, and what the boss can do (cite it in the chat, finish or
// reopen it).
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, EngineMark, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { type Card, type CardStatus, errorText, type Member, type Message } from "../../lib/api";
import { chatMessageId, focusChatMessage, focusComposer } from "../../lib/focus";
import { fullTime, hhmm } from "../../lib/format";
import { actions, EMPTY, getState, useStore } from "../../lib/store";
import { Help } from "../../ui/Form";
import { Tally } from "../../ui/Status";
import { MarkdownBody } from "../chat/Markdown";
import { Detail } from "../panel/Detail";
import { relatedText, stageIcon } from "./stage";
import { CardLinks } from "./TaskLinks";
import { TaskRow, TaskTags } from "./TaskRow";

const RELATED_SHOWN = 3;
/** A description taller than this folds, its last lines fading out (unless only a little is hidden). */
const FOLD_H = 180;
const FOLD_SLACK = 48;

/** Tokens in a few characters: 950, 12.3k, 1.25M (decimal, as design/ writes them). */
const amount = (n: number) =>
  n < 1000 ? String(n) : n < 999_950 ? `${+(n / 1e3).toFixed(1)}k` : `${+(n / 1e6).toFixed(2)}M`;

export function TaskDetail({ card }: { card: Card }) {
  const { t } = useTranslation(["tasks", "common"]);
  const api = useStore((s) => s.api)!;
  const cards = useStore((s) => s.cards[card.group_id] ?? EMPTY) as Card[];
  const members = useStore((s) => s.members[card.group_id] ?? EMPTY) as Member[];
  const messages = useStore((s) => s.messages[card.group_id] ?? EMPTY) as Message[];
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const busy = useMemo(() => new Set(members.filter((m) => m.status === "working").map((m) => m.name)), [members]);
  const kids = useMemo(() => cards.filter((c) => (card.children ?? []).includes(c.id)), [cards, card.children]);
  const kidsDone = kids.filter((k) => k.status === "done").length;
  const owner = members.find((m) => m.name === card.assignee);
  const done = card.status === "done";
  const [moving, setMoving] = useState(false);

  const move = async (status: CardStatus) => {
    if (moving) return;
    setMoving(true);
    try {
      await api.updateCard(card.group_id, card.id, { status });
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setMoving(false);
    }
  };
  const cite = () => {
    actions.draft(card.group_id, (d) => {
      const sep = d.text && !/\s$/.test(d.text) ? " " : "";
      return { text: `${d.text}${sep}#card-${card.id} ` };
    });
    actions.setView("chat");
    requestAnimationFrame(focusComposer);
  };

  return (
    <Detail
      wide={false}
      back={t("back")}
      onBack={() => actions.closeTask()}
      leavesBack={() => {
        const s = getState();
        return s.taskDetail === null && s.panelTab === "tasks" && s.active === card.group_id;
      }}
      title={card.title}
      tools={<small className="task-id">#{card.id}</small>}
      sub={
        <span className="task-who">
          {card.assignee ? (
            <>
              <Avatar
                form={forms[card.assignee]}
                seed={`${card.group_id}:${card.assignee}`}
                size="sm"
                typing={!done && busy.has(card.assignee)}
              />
              <span>{card.assignee}</span>
              {owner && <EngineMark id={owner.engine} size={12} />}
            </>
          ) : (
            <span className="none">{t("unassigned")}</span>
          )}
          <span className="fill" />
          <span className={`task-stage-name ${done ? "done" : ""}`}>
            <Icon name={stageIcon(card)} size={16} />
            {t(`common:stage.${card.status}`)}
          </span>
          <TaskTags card={card} waiting={done ? [] : (card.waiting_on ?? [])} />
        </span>
      }
    >
      <div className="task-detail">
        {card.body.trim() ? (
          <Fold>
            <div className="md">
              <MarkdownBody text={card.body} names={names} cards={cards} />
            </div>
          </Fold>
        ) : (
          <p className="quiet">{t("noBody")}</p>
        )}

        {kids.length > 0 && (
          <section className="task-sec">
            <h4 className="line">
              {t("links.children")}
              <Tally count={kidsDone} total={kids.length} className="task-count" />
              <Help label={t("links.children")} text={t("parentHint")} />
            </h4>
            <div className="detail-tasks">
              {kids.map((k) => (
                <TaskRow key={k.id} card={k} cards={cards} forms={forms} busy={busy} />
              ))}
            </div>
          </section>
        )}

        <CardLinks card={card} cards={cards} />

        {/* the messages about it and its record are a click away */}
        <details className="extra-info">
          <summary className="line">
            <Icon name="chevron-right" size={14} />
            {t("related")}
          </summary>
          <Related card={card} messages={messages} />
        </details>

        <details className="extra-info">
          <summary className="line">
            <Icon name="chevron-right" size={14} />
            {card.usage ? t("recordUsage") : t("record")}
          </summary>
          <div className="task-record">
            {card.usage && (
              <div className="task-usage" title={t("usage.hint")}>
                <span>
                  <b>{amount(card.usage.input + card.usage.cache_read + card.usage.cache_write + card.usage.output)}</b>{" "}
                  {t("usage.tokens")}
                </span>
                <span>{t("usage.runs", { count: card.usage.runs })}</span>
                <span className="quiet">
                  {t("usage.parts", {
                    input: amount(card.usage.input),
                    cached: amount(card.usage.cache_read + card.usage.cache_write),
                    output: amount(card.usage.output),
                  })}
                </span>
              </div>
            )}
            <dl className="task-facts">
              <dt>{t("facts.created")}</dt>
              <dd title={fullTime(card.created_at)}>
                {card.created_by} · {hhmm(card.created_at)}
              </dd>
              <dt>{done ? t("facts.finished") : t("facts.updated")}</dt>
              <dd title={fullTime(card.updated_at)}>{hhmm(card.updated_at)}</dd>
            </dl>
          </div>
        </details>

        <div className="task-actions">
          <button type="button" className="btn" onClick={cite}>
            <Icon name="hash" size={14} />
            {t("cite")}
          </button>
          <span className="fill" />
          {kids.length > 0 ? null : !done ? (
            <button type="button" className="btn ghost" disabled={moving} onClick={() => void move("done")}>
              <Icon name="check" size={14} />
              {t("complete")}
            </button>
          ) : (
            <button type="button" className="btn ghost" disabled={moving} onClick={() => void move("doing")}>
              <Icon name="retry" size={14} />
              {t("reopen")}
            </button>
          )}
        </div>
      </div>
    </Detail>
  );
}

/** The messages that mention the card, newest first: from the loaded chat and the whole history. */
function Related({ card, messages }: { card: Card; messages: Message[] }) {
  const { t } = useTranslation("tasks");
  const api = useStore((s) => s.api)!;
  const [all, setAll] = useState(false);
  // the ones the daemon finds in the whole history: the chat holds only its latest pages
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
  return (
    <section className="task-sec">
      {related.length ? (
        <div className="task-msgs">
          {shown.map((m) => (
            <button
              key={m.id}
              type="button"
              className="task-msg"
              onClick={() => {
                const mounted = document.getElementById(chatMessageId(card.group_id, m.id));
                void focusChatMessage(card.group_id, m.id, mounted ? "smooth" : "instant");
              }}
            >
              <span className="task-msg-head">
                {m.kind !== "system" && <b>{m.sender}</b>}
                <span className="quiet">{hhmm(m.created_at)}</span>
              </span>
              <span className="task-msg-text">{relatedText(m).slice(0, 160)}</span>
            </button>
          ))}
          {related.length > RELATED_SHOWN && (
            <button type="button" className="btn ghost mini" onClick={() => setAll((v) => !v)}>
              {all ? t("relatedRecent") : t("relatedAll", { count: related.length })}
            </button>
          )}
        </div>
      ) : (
        <p className="quiet">{t("noRelated")}</p>
      )}
    </section>
  );
}

/** Long text folded to its first lines, fading out at the bottom; a click unfolds it, and it folds again. */
function Fold({ children }: { children: ReactNode }) {
  const { t } = useTranslation("common");
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(0);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current!;
    const measure = () => setFull(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const tall = full > FOLD_H + FOLD_SLACK;
  const toggle = () => {
    // folding again: keep the description's top in view
    if (open) box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    setOpen(!open);
  };
  return (
    <div ref={box} className={`fold ${tall ? "is-tall" : ""} ${open ? "is-open" : ""}`}>
      <div
        className="fold-clip"
        style={tall ? { maxHeight: open ? full : FOLD_H } : undefined}
        // the faded text unfolds on a click too (links inside keep working)
        onClick={(e) => tall && !open && !(e.target as HTMLElement).closest("a, button") && setOpen(true)}
      >
        <div ref={inner}>{children}</div>
      </div>
      {tall && (
        <button type="button" className="fold-toggle" aria-expanded={open} onClick={toggle}>
          <Icon name="chevron-down" size={12} />
          {open ? t("action.collapse") : t("action.expand")}
        </button>
      )}
    </div>
  );
}
