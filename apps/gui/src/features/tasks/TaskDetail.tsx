// A card's detail as a page of the side panel (<DetailPage>):
// stage badge, #id, optional parent chip, assignee portrait, title + markdown body (inline editable),
// waiting/blocked chips, subtasks with SVG tree lines + meter bar + clickable checkboxes,
// linked cards, related messages, and task record & token usage.
import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, EngineMark, Icon, WorkDot } from "../../design";
import { useForms } from "../../design/helpers";
import { type Card, type CardStatus, errorText, type Message } from "../../lib/api";
import { subtasks } from "../../lib/cards";
import { chatMessageId, focusChatMessage, focusComposer } from "../../lib/focus";
import { fullTime, hhmm, nameAndTitle, shownName } from "../../lib/format";
import { actions, EMPTY, useStore, useTeam } from "../../lib/store";
import { type Action, Actions } from "../../ui/Actions";
import { Field, Help } from "../../ui/Form";
import { useKept } from "../../ui/kept";
import { tip } from "../../ui/tooltip";
import { MarkdownBody } from "../chat/Markdown";
import { DetailPage } from "../panel/DetailPage";
import { NewTaskDialog } from "./NewTaskDialog";
import { relatedText } from "./stage";
import { CardLinks } from "./TaskLinks";
import { TaskRing, TreeJoint } from "./TaskRing";
import { usePart } from "./usePart";
import { useTaskText } from "./useTaskText";

const RELATED_SHOWN = 3;
/** A description taller than this folds, its last lines fading out (unless only a little is hidden). */
const FOLD_H = 180;
const FOLD_SLACK = 48;

/** Tokens in a few characters: 950, 12.3k, 1.25M. */
const amount = (n: number) =>
  n < 1000 ? String(n) : n < 999_950 ? `${+(n / 1e3).toFixed(1)}k` : `${+(n / 1e6).toFixed(2)}M`;

/** The title and text being written, and what they were when the writing began. */
interface Edit {
  title: string;
  body: string;
  from: { title: string; body: string };
}
const changed = (e: Edit) => e.title !== e.from.title || e.body !== e.from.body;

/** A task lists this many subtasks at a time. */
const SUBTASKS = 50;

export function TaskDetail({ card }: { card: Card }) {
  const t = useTaskText(card.group_id);
  const api = useStore((s) => s.api)!;
  const cards = useStore((s) => s.cards[card.group_id] ?? EMPTY) as Card[];
  const members = useTeam(card.group_id);
  const messages = useStore((s) => s.messages[card.group_id] ?? EMPTY) as Message[];
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const busy = useMemo(() => new Set(members.filter((m) => m.status === "working").map((m) => m.name)), [members]);
  const kids = useMemo(() => subtasks(card, cards), [cards, card]);
  const [kidsShown, kidsMore] = usePart(kids, SUBTASKS);
  const parentCard = useMemo(
    () => (card.parent ? cards.find((c) => c.id === card.parent) : undefined),
    [cards, card.parent],
  );
  const kidsDone = kids.filter((k) => k.status === "done").length;
  const kidsPct = kids.length ? Math.round((kidsDone / kids.length) * 100) : 0;
  const owner = members.find((m) => m.name === card.assignee);
  const done = card.status === "done";
  const waiting = done ? [] : (card.waiting_on ?? []);

  const [moving, setMoving] = useState(false);
  const [ticking, setTicking] = useState<Set<number>>(() => new Set());
  const [copied, setCopied] = useState(false);
  const [addingSub, setAddingSub] = useState(false);

  // Inline edit state for title + body (PATCH /cards/{id})
  const [edit, setEdit] = useKept<Edit | null>(`card:${card.group_id}:${card.id}`, null);
  const write = (part: Partial<Edit>) => {
    const next = { ...edit!, ...part };
    setEdit(next, changed(next));
  };
  const stopEdit = () => setEdit(null, false);
  const [titleErr, setTitleErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleInputId = useId();
  const bodyInputId = useId();

  // a done card's body comes when the card is opened
  const bodyMissing = !!card.body_left_out;
  useEffect(() => {
    if (bodyMissing) actions.loadCardBody(card.group_id, card.id).catch((e) => actions.fail(errorText(e)));
  }, [bodyMissing, card.group_id, card.id]);

  // somebody else changed what is being written over
  const overtaken =
    !!edit &&
    !bodyMissing &&
    ((edit.title !== edit.from.title && card.title !== edit.from.title) ||
      (edit.body !== edit.from.body && card.body !== edit.from.body));

  const startEdit = () => {
    const { title, body } = card;
    setTitleErr(null);
    setEdit({ title, body, from: { title, body } }, false);
  };

  const saveEdit = async () => {
    if (!edit) return;
    const trimmed = edit.title.trim();
    if (!trimmed) {
      setTitleErr(t("titleRequired"));
      return;
    }
    const patch: { title?: string; body?: string } = {};
    if (trimmed !== edit.from.title) patch.title = trimmed;
    if (edit.body !== edit.from.body) patch.body = edit.body;
    if (!Object.keys(patch).length) {
      stopEdit();
      return;
    }
    if (saving) return;
    setSaving(true);
    try {
      await api.updateCard(card.group_id, card.id, patch);
      stopEdit();
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setSaving(false);
    }
  };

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

  const handOver = async (assignee: string) => {
    try {
      await api.updateCard(card.group_id, card.id, { assignee });
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

  const toggleSubtask = async (sub: Card) => {
    if (ticking.has(sub.id)) return;
    setTicking((prev) => new Set(prev).add(sub.id));
    try {
      const next: CardStatus = sub.status === "done" ? "todo" : "done";
      await api.updateCard(sub.group_id, sub.id, { status: next });
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setTicking((prev) => {
        const next = new Set(prev);
        next.delete(sub.id);
        return next;
      });
    }
  };

  const cite = () => {
    actions.draft(card.group_id, (d) => {
      const sep = d.text && !/\s$/.test(d.text) ? " " : "";
      return { text: `${d.text}${sep}#card-${card.id} ` };
    });
    actions.closeTask();
    actions.setView("chat");
    requestAnimationFrame(focusComposer);
  };

  const copyId = () => {
    void navigator.clipboard?.writeText(`#card-${card.id}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handOverChildren: Action[] = members.map((m) => ({
    id: `assign-${m.name}`,
    label: shownName(m.name),
    leading: <Avatar form={forms[m.name]} seed={`${card.group_id}:${m.name}`} size="sm" />,
    meta: m.title || m.role || undefined,
    selected: card.assignee === m.name,
    onSelect: () => void handOver(m.name),
  }));
  if (card.assignee) {
    handOverChildren.push({
      id: "assign-none",
      label: t("unassigned"),
      icon: "close",
      separatorBefore: true,
      onSelect: () => void handOver(""),
    });
  }
  const menuItems: Action[] = [
    { id: "edit", label: t("editTask"), icon: "edit", disabled: bodyMissing, onSelect: startEdit },
    {
      id: "handover",
      label: t("handOver"),
      icon: "person",
      disabled: members.length === 0 && !card.assignee,
      children: handOverChildren,
    },
  ];
  if (!card.parent) {
    menuItems.push({
      id: "add-sub",
      label: t("newSubtask"),
      icon: "add",
      onSelect: () => setAddingSub(true),
    });
  }
  if (kids.length === 0) {
    menuItems.push({
      id: "toggle-status",
      label: done ? t("reopen") : t("complete"),
      icon: done ? "retry" : "check",
      separatorBefore: true,
      disabled: moving,
      onSelect: () => void move(done ? "doing" : "done"),
    });
  }

  const badgeTone = card.flags.includes("blocked")
    ? "bad"
    : card.flags.includes("needs")
      ? "warn"
      : done
        ? "good"
        : card.status === "doing"
          ? "accent"
          : "";

  const totalTokens = card.usage
    ? card.usage.input + card.usage.cache_read + card.usage.cache_write + card.usage.output
    : 0;

  return (
    <DetailPage
      className={`task-reader-detail ${edit ? "is-editing" : ""}`}
      label={t("back")}
      shows={card.id}
      onClose={() => {
        // (what is written stays for the next time; an editor nobody wrote in only closes)
        if (edit && !changed(edit)) stopEdit();
        else actions.closeTask();
      }}
      title={card.title}
      tools={
        <>
          <button type="button" className="btn ghost mini" onClick={cite}>
            <Icon name="quote" size={14} />
            {t("cite")}
          </button>
          <button
            type="button"
            className="tool mini"
            aria-label={copied ? t("copiedId") : t("copyId")}
            {...tip(copied ? t("copiedId") : t("copyId"))}
            onClick={copyId}
          >
            <Icon name={copied ? "check" : "copy"} size={15} />
          </button>
          <Actions label={t("moreActions")} items={menuItems} compact />
        </>
      }
      sub={
        <div className="task-meta-line">
          <span className={`badge ${badgeTone}`}>{t(`common:stage.${card.status}`)}</span>
          <span className="task-id">#{card.id}</span>
          {parentCard && (
            <>
              <span aria-hidden="true">·</span>
              <button type="button" className="task-parent-chip" onClick={() => actions.openCard(parentCard.id)}>
                <span className="task-id">#{parentCard.id}</span>
                <span className="clip">{parentCard.title}</span>
              </button>
            </>
          )}
          <span className="task-owner-line">
            {card.assignee ? (
              <>
                <span className="clip">{owner ? nameAndTitle(owner) : shownName(card.assignee)}</span>
                {owner && <EngineMark id={owner.engine} size={12} />}
                <Avatar
                  form={forms[card.assignee]}
                  seed={`${card.group_id}:${card.assignee}`}
                  working={!done && busy.has(card.assignee)}
                />
              </>
            ) : (
              <span className="none">{t("unassigned")}</span>
            )}
          </span>
        </div>
      }
    >
      <div className="task-view" data-task={card.id}>
        <div className="task-summary">
          {edit ? (
            <form
              className="task-editor"
              onSubmit={(e) => {
                e.preventDefault();
                void saveEdit();
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void saveEdit();
                } else if (e.key === "Escape" && !changed(edit)) {
                  e.preventDefault();
                  e.stopPropagation();
                  stopEdit();
                }
              }}
            >
              <Field label={t("titleLabel")} htmlFor={titleInputId} error={titleErr}>
                <input
                  id={titleInputId}
                  autoFocus
                  className="input"
                  maxLength={120}
                  value={edit.title}
                  disabled={saving}
                  aria-invalid={titleErr ? "true" : undefined}
                  onChange={(e) => {
                    write({ title: e.target.value });
                    if (titleErr) setTitleErr(null);
                  }}
                />
              </Field>
              <Field label={t("bodyLabel")} htmlFor={bodyInputId}>
                <textarea
                  id={bodyInputId}
                  className="input"
                  rows={5}
                  value={edit.body}
                  disabled={saving}
                  placeholder={t("bodyPlaceholder")}
                  onChange={(e) => write({ body: e.target.value })}
                />
              </Field>
              {overtaken && <p className="edit-overtaken">{t("overtaken")}</p>}
              <div className="task-editor-foot">
                <button type="button" className="btn ghost mini" disabled={saving} onClick={stopEdit}>
                  {t("common:action.cancel")}
                </button>
                <button type="submit" className="btn primary mini" disabled={saving}>
                  {t("common:action.save")}
                </button>
              </div>
            </form>
          ) : card.body.trim() ? (
            <Fold>
              <div className="md">
                <MarkdownBody text={card.body} names={names} />
              </div>
            </Fold>
          ) : bodyMissing ? null : (
            <p className="quiet">{t("noBody")}</p>
          )}

          {(card.flags.length > 0 || waiting.length > 0) && (
            <div className="task-flags-row">
              {card.flags.includes("blocked") && (
                <span className="badge bad">
                  <Icon name="stage-blocked" size={14} />
                  {t("common:flag.blocked")}
                </span>
              )}
              {!done && card.flags.includes("needs") && (
                <span className="badge warn">
                  <Icon name="choice" size={14} />
                  {t("common:flag.needs")}
                </span>
              )}
              {waiting.map((wid) => (
                <button key={wid} type="button" className="waiting-chip" onClick={() => actions.openCard(wid)}>
                  <Icon name="clock" size={15} />
                  <span>{t("waitsOnDetail", { id: wid })}</span>
                  <Icon name="chevron-right" size={13} />
                </button>
              ))}
            </div>
          )}
        </div>

        {kids.length > 0 && (
          <section className="subtask-sec">
            <div className="subtask-sec-head">
              <TaskRing percent={kidsPct} size={16} tone={kidsDone === kids.length ? "good" : "accent"} />
              <b>{t("links.children")}</b>
              <Help label={t("links.children")} text={t("parentHint")} />
              <small className="task-count">
                {kidsDone} / {kids.length}
              </small>
              <button
                type="button"
                className="tool mini"
                aria-label={t("newSubtask")}
                {...tip(t("newSubtask"))}
                onClick={() => setAddingSub(true)}
              >
                <Icon name="add" size={15} />
              </button>
            </div>
            <div className={`meter-bar ${kidsDone === kids.length ? "is-complete" : ""}`} aria-hidden="true">
              <i style={{ transform: `scaleX(${kidsPct / 100})` }} />
            </div>
            <div className="subtask-lines">
              {kidsShown.map((k) => {
                const kDone = k.status === "done";
                const kRunning = k.status === "doing" && !!k.assignee && busy.has(k.assignee);
                const kBusy = ticking.has(k.id);
                return (
                  <div className="subtask-line" key={k.id} data-sub={k.id} data-done={kDone}>
                    <TreeJoint span={20} />
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={kDone}
                      aria-label={k.title}
                      disabled={kBusy}
                      className="subtask-check"
                      onClick={() => void toggleSubtask(k)}
                    >
                      <span className="tick">
                        <Icon name="check" size={12} />
                      </span>
                    </button>
                    <button type="button" className="subtask-open clip" onClick={() => actions.openCard(k.id)}>
                      {k.title}
                    </button>
                    <TaskFlags card={k} waiting={kDone ? [] : (k.waiting_on ?? [])} />
                    {kRunning && (
                      <span className="step-live">
                        <WorkDot />
                        {t("running")}
                      </span>
                    )}
                    {k.assignee && <span className="meta">{k.assignee}</span>}
                    {k.assignee && (
                      <Avatar
                        form={forms[k.assignee]}
                        seed={`${card.group_id}:${k.assignee}`}
                        size="sm"
                        title={k.assignee}
                      />
                    )}
                  </div>
                );
              })}
            </div>
            {kidsMore}
          </section>
        )}

        <CardLinks card={card} cards={cards} />

        <Related card={card} messages={messages} forms={forms} />

        <section className="task-history">
          <h4>{card.usage ? t("recordUsage") : t("record")}</h4>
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
            <span {...tip(fullTime(card.created_at))}>
              {t("facts.created")} {card.created_by} {hhmm(card.created_at)}
            </span>
            {" · "}
            <span {...tip(fullTime(card.updated_at))}>
              {done ? t("facts.finished") : t("facts.updated")} {hhmm(card.updated_at)}
            </span>
          </small>
        </section>
      </div>

      {addingSub && (
        <NewTaskDialog groupId={card.group_id} defaultParent={card.id} onClose={() => setAddingSub(false)} />
      )}
    </DetailPage>
  );
}

/** The messages that mention the card, newest first: from the loaded chat and the whole history. */
function Related({ card, messages, forms }: { card: Card; messages: Message[]; forms: Record<string, string> }) {
  const t = useTaskText(card.group_id);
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
  return (
    <section className="task-history">
      <h4>{t("related")}</h4>
      {related.length ? (
        <div className="task-msgs">
          {shown.map((m) => (
            <button
              key={m.id}
              type="button"
              className="task-msg"
              onClick={() => {
                actions.closeTask();
                const mounted = document.getElementById(chatMessageId(card.group_id, m.id));
                void focusChatMessage(card.group_id, m.id, mounted ? "smooth" : "instant");
              }}
            >
              {m.kind !== "system" && <Avatar form={forms[m.sender]} seed={`${card.group_id}:${m.sender}`} size="sm" />}
              {m.kind !== "system" && <span className="task-msg-sender">{shownName(m.sender)}</span>}
              <span className="task-msg-text clip">{relatedText(m).slice(0, 160)}</span>
              <time>{hhmm(m.created_at)}</time>
              <Icon name="chevron-right" size={12} />
            </button>
          ))}
          {related.length > RELATED_SHOWN && (
            <button type="button" className="btn ghost mini task-related-more" onClick={() => setAll((v) => !v)}>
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
    const ro = new ResizeObserver(() => requestAnimationFrame(measure));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const tall = full > FOLD_H + FOLD_SLACK;
  const toggle = () => {
    if (open) box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    setOpen(!open);
  };

  return (
    <div ref={box} className={`fold ${tall ? "is-tall" : ""} ${open ? "is-open" : ""}`}>
      <div
        className="fold-clip"
        style={tall ? { maxHeight: open ? full : FOLD_H } : undefined}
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

/** Compact inline flags on a task or subtask row (blocked / needs boss / waiting on cards). */
function TaskFlags({ card, waiting }: { card: Card; waiting: number[] }) {
  const { t } = useTranslation(["tasks", "common"]);
  return (
    <>
      {card.flags.includes("blocked") && <small className="task-flag bad">{t("common:flag.blocked")}</small>}
      {card.flags.includes("needs") && <small className="task-flag warn">{t("common:flag.needs")}</small>}
      {card.open && card.status !== "done" && (
        <small
          className={`task-flag ${card.open.kind === "problem" ? "bad" : card.open.kind === "question" ? "warn" : "dim"}`}
        >
          {t(`open.${card.open.kind}`)}
        </small>
      )}
      {waiting.length > 0 && (
        <small className="task-flag dim" {...tip(t("waitsOnTitle", { ids: waiting.map((id) => `#${id}`).join(", ") }))}>
          {t("waitsOn", { ids: waiting.map((id) => `#${id}`).join(", ") })}
        </small>
      )}
    </>
  );
}
