// A card's detail as a page of the side panel (<DetailPage>):
// its state, #id, optional parent, clickable assignee, title (inline editable in place); why it stands still
// (open boss question, problem/question/sent back, failed turn, unmet prerequisites by name); the markdown body;
// subtasks (finished/dropped behind unfolding lines); linked cards; related messages; and its record.
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { reduced } from "../../design/motion";
import { type Card, type CardStatus, errorText, type Message } from "../../lib/api";
import { stageOf, subtasks } from "../../lib/cards";
import { chatMessageId, focusChatMessage, focusComposer } from "../../lib/focus";
import { askPrompt, fullTime, nameAndTitle, plain, runError, shortWhen, shownName } from "../../lib/format";
import { actions, EMPTY, useStore, useTeam } from "../../lib/store";
import { type Action, Actions } from "../../ui/Actions";
import { useKept } from "../../ui/kept";
import { PaneState } from "../../ui/PaneState";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { MarkdownBody } from "../chat/Markdown";
import { DetailPage } from "../panel/DetailPage";
import { SHOW_TASK_FACTS, stripShownFacts } from "./facts";
import { NewTaskDialog } from "./NewTaskDialog";
import { relatedText } from "./stage";
import { TaskCheckpoints, TaskOutcome, TaskResult } from "./TaskFacts";
import { CardLinks } from "./TaskLinks";
import { TaskRow } from "./TaskRow";
import { usePart } from "./usePart";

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

const OPEN_ICON = {
  finished: "check",
  question: "chat",
  problem: "warning",
  sent_back: "retry",
} as const;

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll" || p.classList.contains("page-body")) return p;
  }
  return null;
}

function findFailedTurn(card: Card, messages: Message[]) {
  if (card.status === "done" || !card.flags.includes("blocked") || card.open) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind !== "system" || m.meta?.code !== "turn_failed") continue;
    const params = m.meta.params as
      { member?: string; error?: string; run?: number; card?: { id?: number } | null } | undefined;
    if (params?.card?.id !== card.id) continue;
    return {
      member: params.member || card.assignee || "",
      error: typeof params.error === "string" ? runError(params.error) : "",
      run: typeof params.run === "number" ? params.run : undefined,
      at: m.created_at,
    };
  }
  return undefined;
}

export function TaskDetail({ card }: { card: Card }) {
  const { t } = useTranslation(["tasks", "common"]);
  const api = useStore((s) => s.api)!;
  const cards = useStore((s) => s.cards[card.group_id] ?? EMPTY) as Card[];
  const members = useTeam(card.group_id);
  const messages = useStore((s) => s.messages[card.group_id] ?? EMPTY) as Message[];
  const asks = useStore((s) => s.asks[card.group_id] ?? EMPTY) as Message[];
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const busy = useMemo(
    () => new Set(members.filter((m) => m.status === "working").map((m) => `${card.group_id}:${m.name}`)),
    [members, card.group_id],
  );
  const kids = useMemo(() => subtasks(card, cards), [cards, card]);
  const kidsOpen = useMemo(() => kids.filter((k) => k.status !== "done"), [kids]);
  const kidsDone = useMemo(() => kids.filter((k) => stageOf(k) === "done"), [kids]);
  const kidsDropped = useMemo(() => kids.filter((k) => stageOf(k) === "dropped"), [kids]);
  const [openShown, openMore] = usePart(kidsOpen, SUBTASKS);
  const [doneShown, doneMore] = usePart(kidsDone, SUBTASKS);
  const [droppedShown, droppedMore] = usePart(kidsDropped, SUBTASKS);
  const parentCard = useMemo(
    () => (card.parent ? cards.find((c) => c.id === card.parent) : undefined),
    [cards, card.parent],
  );
  const owner = members.find((m) => m.name === card.assignee);
  const done = card.status === "done";
  const dropped = stageOf(card) === "dropped";
  const waiting = useMemo(() => (done ? [] : (card.waiting_on ?? [])), [done, card.waiting_on]);

  const [moving, setMoving] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);
  const [droppedOpen, setDroppedOpen] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  useEffect(() => {
    if (!copiedId) return;
    const id = window.setTimeout(() => setCopiedId(false), 1500);
    return () => clearTimeout(id);
  }, [copiedId]);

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
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const isEditing = !!edit;

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const scroller = scrollParentOf(el);
    const scrollTop = scroller?.scrollTop ?? 0;
    const prevHeight = el.getBoundingClientRect().height;
    el.style.height = "auto";
    const nextHeight = Math.max(el.scrollHeight, 88);
    el.style.height = `${nextHeight}px`;
    if (scroller) {
      if (scroller.scrollTop !== scrollTop) scroller.scrollTop = scrollTop;
      if (nextHeight > prevHeight && el === document.activeElement && el.selectionEnd === el.value.length) {
        const bottomGap = el.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
        if (bottomGap > 0 && bottomGap < 80) scroller.scrollTop = scrollTop + bottomGap + 16;
      }
    }
  }, [edit?.body, isEditing]);

  // a done card's body comes when the card is opened
  const bodyMissing = !!card.body_left_out;
  const bodyKey = `${card.group_id}:${card.id}`;
  const [bodyErrState, setBodyErrState] = useState<{ key: string; error: unknown } | null>(null);
  const bodyErr = bodyMissing && bodyErrState?.key === bodyKey ? bodyErrState.error : null;
  const retryBody = useCallback(() => {
    setBodyErrState(null);
    void actions.loadCardBody(card.group_id, card.id).catch((e) => setBodyErrState({ key: bodyKey, error: e }));
  }, [card.group_id, card.id, bodyKey]);
  useEffect(() => {
    if (!bodyMissing) return;
    let cancelled = false;
    void actions.loadCardBody(card.group_id, card.id).then(
      () => {
        if (!cancelled) setBodyErrState(null);
      },
      (e) => {
        if (!cancelled) setBodyErrState({ key: bodyKey, error: e });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [bodyMissing, card.group_id, card.id, bodyKey]);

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
      titleRef.current?.focus();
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

  const cite = () => {
    actions.draft(card.group_id, (d) => {
      const sep = d.text && !/\s$/.test(d.text) ? " " : "";
      return { text: `${d.text}${sep}#card-${card.id} ` };
    });
    actions.closeTask();
    requestAnimationFrame(focusComposer);
  };

  const copyId = () => {
    void navigator.clipboard?.writeText(`#card-${card.id}`);
    setCopiedId(true);
  };

  const jumpToMessage = (messageId: number) => {
    actions.closeTask();
    const mounted = document.getElementById(chatMessageId(card.group_id, messageId));
    void focusChatMessage(card.group_id, messageId, mounted && !reduced() ? "smooth" : "instant");
  };

  // Why the task stands still: open boss question, open report (problem / question / sent back / finished),
  // or a failed turn that left it blocked.
  const askHold = useMemo(() => {
    if (done) return undefined;
    if (card.asks != null) {
      return asks.find((m) => m.id === card.asks) ?? messages.find((m) => m.id === card.asks);
    }
    if (card.flags.includes("needs")) {
      return asks.find((m) => m.sender === card.assignee) ?? (asks.length === 1 ? asks[0] : undefined);
    }
    return undefined;
  }, [done, card, asks, messages]);

  const shownResult = SHOW_TASK_FACTS.result && card.result?.text?.trim() ? card.result : null;
  // what came of it is read first once there is nothing left to do but to check it
  const resultFirst = done || card.open?.kind === "finished";

  const openHold = useMemo(() => {
    if (done || !card.open) return undefined;
    if (askHold && card.open.message === askHold.id) return undefined;
    // (what was handed in stands under Result)
    if (shownResult && card.open.message === shownResult.message) return undefined;
    const msg = messages.find((m) => m.id === card.open!.message);
    const text = card.open.text || (msg ? relatedText(msg) : "");
    return { ...card.open, text };
  }, [done, card, askHold, messages, shownResult]);

  const failedTurn = findFailedTurn(card, messages);

  const shownOutcome = SHOW_TASK_FACTS.outcome && card.outcome?.trim() ? card.outcome.trim() : null;
  const shownCheckpoints = SHOW_TASK_FACTS.checkpoints && card.checkpoints?.length ? card.checkpoints : undefined;
  const hasFacts = !!(shownResult || shownOutcome || shownCheckpoints);
  const displayBody = useMemo(
    () => stripShownFacts(card.body, { outcome: shownOutcome, checkpoints: shownCheckpoints }),
    [card.body, shownOutcome, shownCheckpoints],
  );

  const hasHolds = !!(askHold || openHold || failedTurn || waiting.length > 0);
  const hasOtherContent = hasHolds || hasFacts || kids.length > 0 || !!(card.dropped && dropped) || done;

  const handOverChildren: Action[] = members.map((m) => ({
    id: `assign-${m.name}`,
    label: shownName(m.name),
    leading: <Avatar form={forms[m.name]} seed={`${card.group_id}:${m.name}`} size="sm" />,
    meta: m.title || undefined,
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
    { id: "cite", label: t("cite"), icon: "quote", onSelect: cite },
    { id: "copy", label: copiedId ? t("copiedId") : t("copyId"), icon: copiedId ? "check" : "copy", onSelect: copyId },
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

  // one word for how it stands, matching the board row
  const flag = done
    ? undefined
    : card.flags.includes("blocked")
      ? "blocked"
      : card.flags.includes("needs")
        ? "needs"
        : undefined;
  const openKind = !done && !flag ? card.open?.kind : undefined;
  const state = flag ? t(`common:flag.${flag}`) : openKind ? t(`open.${openKind}`) : t(`common:stage.${stageOf(card)}`);
  const tone =
    flag === "blocked" || openKind === "problem"
      ? "bad"
      : flag === "needs" || openKind === "question"
        ? "warn"
        : done && !dropped
          ? "good"
          : !openKind && card.status === "doing"
            ? "doing"
            : "";
  // a card under the title says its state only when the line above the title says another one
  const holdLabel = (label: string) => label !== state && <span className="task-hold-label">{label}</span>;
  const kidRow = (k: Card) => <TaskRow key={k.id} card={k} cards={cards} members={members} forms={forms} busy={busy} />;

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
      tools={<Actions label={t("moreActions")} items={menuItems} compact />}
      sub={
        <div className="task-meta-line">
          <span className={`state-word ${tone}`}>{state}</span>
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
          {card.assignee ? (
            <button
              type="button"
              className="task-owner-line"
              onClick={() => actions.openMember(card.assignee!, card.group_id)}
            >
              <span className="clip">{owner ? nameAndTitle(owner) : shownName(card.assignee)}</span>
              <Avatar
                form={forms[card.assignee]}
                seed={`${card.group_id}:${card.assignee}`}
                working={!done && busy.has(`${card.group_id}:${card.assignee}`)}
              />
            </button>
          ) : (
            <span className="task-owner-line">
              <span className="none">{t("unassigned")}</span>
            </span>
          )}
        </div>
      }
    >
      <div className="task-view" data-task={card.id}>
        {edit && (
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
            <div className="task-edit-head">
              <input
                ref={titleRef}
                id={titleInputId}
                aria-label={t("titleLabel")}
                autoFocus
                className="input task-edit-title"
                maxLength={120}
                value={edit.title}
                disabled={saving}
                aria-invalid={titleErr ? "true" : undefined}
                placeholder={t("titlePlaceholder")}
                onChange={(e) => {
                  write({ title: e.target.value });
                  if (titleErr && e.target.value.trim()) setTitleErr(null);
                }}
              />
              {titleErr && (
                <small className="alert" role="alert">
                  {titleErr}
                </small>
              )}
            </div>
            <textarea
              ref={bodyRef}
              id={bodyInputId}
              aria-label={t("bodyLabel")}
              className="input task-edit-body"
              rows={3}
              value={edit.body}
              disabled={saving}
              placeholder={t("bodyPlaceholder")}
              onChange={(e) => write({ body: e.target.value })}
            />
            {overtaken && <p className="edit-overtaken">{t("overtaken")}</p>}
            <div className="task-editor-foot">
              <button type="button" className="btn ghost mini" disabled={saving} onClick={stopEdit}>
                {t("common:action.cancel")}
              </button>
              <button type="submit" className="btn primary mini" disabled={saving || !!titleErr}>
                {t("common:action.save")}
              </button>
            </div>
          </form>
        )}

        {hasHolds && (
          <div className="task-holds">
            {askHold && (
              <div className="task-hold warn">
                <div className="task-hold-head">
                  <Icon name="chat" size={14} />
                  {holdLabel(t("common:flag.needs"))}
                  <span className="task-hold-meta">
                    {shownName(askHold.sender)}
                    {" · "}
                    <time dateTime={askHold.created_at} {...tip(fullTime(askHold.created_at))}>
                      {shortWhen(askHold.created_at)}
                    </time>
                  </span>
                  <button type="button" className="btn mini" onClick={() => jumpToMessage(askHold.id)}>
                    {t("answer")}
                  </button>
                </div>
                <p className="task-hold-text">{plain(askPrompt(askHold), true)}</p>
              </div>
            )}

            {openHold && (
              <div
                className={`task-hold ${openHold.kind === "problem" ? "bad" : openHold.kind === "question" ? "warn" : ""}`}
              >
                <div className="task-hold-head">
                  <Icon name={OPEN_ICON[openHold.kind]} size={14} />
                  {holdLabel(t(`open.${openHold.kind}`))}
                  <span className="task-hold-meta">
                    {shownName(openHold.by)}
                    {" · "}
                    <time dateTime={openHold.at} {...tip(fullTime(openHold.at))}>
                      {shortWhen(openHold.at)}
                    </time>
                  </span>
                  <button type="button" className="btn mini" onClick={() => jumpToMessage(openHold.message)}>
                    {t("openInChat")}
                  </button>
                </div>
                {openHold.text && <p className="task-hold-text">{openHold.text}</p>}
              </div>
            )}

            {failedTurn && (
              <div className="task-hold bad">
                <div className="task-hold-head">
                  <Icon name="warning" size={14} />
                  {holdLabel(t("common:flag.blocked"))}
                  <span className="task-hold-meta">
                    {failedTurn.member ? `${shownName(failedTurn.member)} · ` : ""}
                    <time dateTime={failedTurn.at} {...tip(fullTime(failedTurn.at))}>
                      {shortWhen(failedTurn.at)}
                    </time>
                  </span>
                  {failedTurn.member && failedTurn.run !== undefined && (
                    <button
                      type="button"
                      className="btn mini"
                      onClick={() => actions.showMemberLog(failedTurn.member, failedTurn.run, card.group_id)}
                    >
                      {t("openLog")}
                    </button>
                  )}
                </div>
                {failedTurn.error && <p className="task-hold-text">{failedTurn.error}</p>}
              </div>
            )}

            {waiting.length > 0 && (
              <div className="task-waits">
                {waiting.map((wid) => {
                  const target = cards.find((c) => c.id === wid);
                  return (
                    <button key={wid} type="button" className="waiting-chip" onClick={() => actions.openCard(wid)}>
                      <Icon name="clock" size={14} />
                      <span className="waiting-label">{t("waitsFor")}</span>
                      <span className="waiting-title clip">{target ? target.title : `#${wid}`}</span>
                      {target && <span className="task-id">#{wid}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {card.dropped && dropped && (
          <section className="task-history">
            <h4>{t("whyDropped")}</h4>
            <p className="task-why">{card.dropped}</p>
          </section>
        )}

        {!edit && hasFacts && (
          <div className="task-facts">
            {resultFirst && <TaskResult result={shownResult} onOpenMessage={jumpToMessage} />}
            <TaskOutcome outcome={shownOutcome} />
            <TaskCheckpoints checkpoints={shownCheckpoints} names={names} />
            {!resultFirst && <TaskResult result={shownResult} onOpenMessage={jumpToMessage} />}
          </div>
        )}

        {!edit && (displayBody.trim() || bodyMissing || !hasOtherContent) && (
          <div className="task-summary">
            {displayBody.trim() ? (
              <Fold>
                <div className="md">
                  <MarkdownBody text={displayBody} names={names} />
                </div>
              </Fold>
            ) : bodyMissing ? (
              bodyErr ? (
                <PaneState text={t("bodyFailed")} error={bodyErr} onRetry={retryBody} />
              ) : (
                <PaneState loading text={t("bodyLoading")} />
              )
            ) : (
              <p className="quiet">{t("noBody")}</p>
            )}
          </div>
        )}

        {kids.length > 0 && (
          <section className="subtask-sec">
            <h4 className="line-head">
              {t("links.children")}
              {kids.length > kidsDropped.length && (
                <span className="board-count">
                  {kidsDone.length}/{kids.length - kidsDropped.length}
                </span>
              )}
            </h4>
            {openShown.map(kidRow)}
            {openMore}
            {kidsDone.length > 0 && (
              <>
                <QuietLine open={doneOpen} count={kidsDone.length} onClick={() => setDoneOpen(!doneOpen)}>
                  {t("common:stage.done")}
                </QuietLine>
                <Unfold open={doneOpen}>
                  {doneShown.map(kidRow)}
                  {doneMore}
                </Unfold>
              </>
            )}
            {kidsDropped.length > 0 && (
              <>
                <QuietLine open={droppedOpen} count={kidsDropped.length} onClick={() => setDroppedOpen(!droppedOpen)}>
                  {t("common:stage.dropped")}
                </QuietLine>
                <Unfold open={droppedOpen}>
                  {droppedShown.map(kidRow)}
                  {droppedMore}
                </Unfold>
              </>
            )}
          </section>
        )}

        <CardLinks card={card} cards={cards} omitWaiting={waiting} busy={busy} />

        <Related card={card} messages={messages} forms={forms} />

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
                <span {...tip(fullTime(card.created_at))}>
                  {t("facts.created")} {shownName(card.created_by)} {shortWhen(card.created_at)}
                </span>
                {" · "}
                <span {...tip(fullTime(card.updated_at))}>
                  {done && !dropped ? t("facts.finished") : t("facts.updated")} {shortWhen(card.updated_at)}
                </span>
              </small>
            </div>
          </Unfold>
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
              actions.closeTask();
              const mounted = document.getElementById(chatMessageId(card.group_id, m.id));
              void focusChatMessage(card.group_id, m.id, mounted && !reduced() ? "smooth" : "instant");
            }}
          >
            {m.kind !== "system" && <Avatar form={forms[m.sender]} seed={`${card.group_id}:${m.sender}`} size="sm" />}
            {m.kind !== "system" && <span className="task-msg-sender">{shownName(m.sender)}</span>}
            <span className="task-msg-text clip">{relatedText(m).slice(0, 160)}</span>
            <time dateTime={m.created_at} {...tip(fullTime(m.created_at))}>
              {shortWhen(m.created_at)}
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
    if (open) box.current?.scrollIntoView({ block: "nearest", behavior: reduced() ? "instant" : "smooth" });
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
          <Icon name="chevron-down" size={16} />
          {open ? t("action.collapse") : t("action.expand")}
        </button>
      )}
    </div>
  );
}
