// A card's detail as a page of the side panel (<DetailPage>):
// its state, #id, optional parent, clickable assignee, title (inline editable in place); why it stands still
// (open boss question, problem/question/sent back, failed turn, unmet prerequisites by name); the markdown body;
// subtasks (finished/dropped behind unfolding lines); linked cards; related messages; and its record.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import { useForms } from "../../design/helpers";
import { type Card, type CardStatus, errorText, type Message } from "../../lib/api";
import { stageOf, subtasks } from "../../lib/cards";
import { focusComposer, goTo } from "../../lib/focus";
import { nameAndTitle, shownName } from "../../lib/format";
import { actions, EMPTY, useStore, useTeam } from "../../lib/store";
import { type Action, Actions } from "../../ui/Actions";
import { useKept } from "../../ui/kept";
import { QuietLine } from "../../ui/QuietLine";
import { Unfold } from "../../ui/Unfold";
import { DetailPage } from "../panel/DetailPage";
import { stripShownFacts } from "./facts";
import { NewTaskDialog } from "./NewTaskDialog";
import { taskPresentation } from "./presentation";
import { type TaskEdit, TaskEditor } from "./TaskEditor";
import { TaskRecord, TaskRelated } from "./TaskHistory";
import { CardLinks } from "./TaskLinks";
import { TaskReader } from "./TaskReader";
import { TaskRow } from "./TaskRow";
import { usePart } from "./usePart";

const changed = (e: TaskEdit) => e.title !== e.from.title || e.body !== e.from.body;

/** A task lists this many subtasks at a time. */
const SUBTASKS = 50;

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

  const [moving, setMoving] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);
  const [droppedOpen, setDroppedOpen] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  useEffect(() => {
    if (!copiedId) return;
    const id = window.setTimeout(() => setCopiedId(false), 1500);
    return () => clearTimeout(id);
  }, [copiedId]);

  // Inline edit state for title + body (PATCH /cards/{id})
  const [edit, setEdit] = useKept<TaskEdit | null>(`card:${card.group_id}:${card.id}`, null);
  const write = (part: Partial<TaskEdit>) => {
    const next = { ...edit!, ...part };
    setEdit(next, changed(next));
  };
  const stopEdit = () => setEdit(null, false);
  const startEdit = () => {
    const { title, body } = card;
    setEdit({ title, body, from: { title, body } }, false);
  };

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
    void goTo(card.group_id).then((arrived) => {
      if (arrived) requestAnimationFrame(focusComposer);
    });
  };

  const copyId = () => {
    void navigator.clipboard?.writeText(`#card-${card.id}`);
    setCopiedId(true);
  };

  const jumpToMessage = (messageId: number) => {
    void goTo(card.group_id, messageId);
  };

  const presentation = useMemo(() => taskPresentation(card, messages, asks), [card, messages, asks]);
  const { done, dropped, waiting, shownOutcome, shownCheckpoints, hasFacts, hasHolds, flag, openKind, tone } =
    presentation;
  const displayBody = useMemo(
    () => stripShownFacts(card.body, { outcome: shownOutcome, checkpoints: shownCheckpoints }),
    [card.body, shownOutcome, shownCheckpoints],
  );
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

  const state = flag ? t(`common:flag.${flag}`) : openKind ? t(`open.${openKind}`) : t(`common:stage.${stageOf(card)}`);
  const kidRow = (k: Card) => <TaskRow key={k.id} card={k} cards={cards} members={members} forms={forms} busy={busy} />;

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
          <TaskEditor
            key={`${card.group_id}:${card.id}`}
            card={card}
            edit={edit}
            dirty={changed(edit)}
            bodyMissing={bodyMissing}
            onWrite={write}
            onStop={stopEdit}
          />
        )}

        <TaskReader
          card={card}
          cards={cards}
          names={names}
          presentation={presentation}
          state={state}
          displayBody={displayBody}
          bodyMissing={bodyMissing}
          bodyErr={bodyErr}
          retryBody={retryBody}
          hasOtherContent={hasOtherContent}
          editing={!!edit}
          onJumpToMessage={jumpToMessage}
        />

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

        <TaskRelated card={card} messages={messages} forms={forms} />

        <TaskRecord card={card} done={done} dropped={dropped} />
      </div>

      {addingSub && (
        <NewTaskDialog groupId={card.group_id} defaultParent={card.id} onClose={() => setAddingSub(false)} />
      )}
    </DetailPage>
  );
}
