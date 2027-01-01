// A card's detail as a page of the side panel (<DetailPage>):
// its state, #id, optional parent, clickable assignee, title (inline editable in place); why it stands still
// (open boss question, problem/question/sent back, failed turn, unmet prerequisites by name); its subtasks
// (finished/dropped behind unfolding lines); the markdown body; linked cards; related messages; and its record.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import { type Card, type CardStatus, errorText, type Message } from "../../lib/api";
import { stageOf, subtasks } from "../../lib/cards";
import { type FailedTask, failedTasks, retryingCard } from "../../lib/failed";
import { focusComposer, goTo } from "../../lib/focus";
import { nameAndTitle, shownName, triesAgainText } from "../../lib/format";
import { actions, EMPTY, type Teammate, useStore, useTeam } from "../../lib/store";
import { useForms } from "../../lib/useForms";
import { type Action, Actions } from "../../ui/Actions";
import { useKept } from "../../ui/kept";
import { QuietLine } from "../../ui/QuietLine";
import { Unfold } from "../../ui/Unfold";
import { DetailPage } from "../panel/DetailPage";
import { currentAction } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { solesOf, useAtTask } from "./atTask";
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

function useCardBodyLoader(card: Card) {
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

  return { bodyMissing, bodyErr, retryBody };
}

interface DetailMenuOptions {
  card: Card;
  members: Teammate[];
  forms: Record<string, string>;
  hasKids: boolean;
  done: boolean;
  bodyMissing: boolean;
  copiedId: boolean;
  moving: boolean;
  onCite: () => void;
  onCopyId: () => void;
  onEdit: () => void;
  onHandOver: (assignee: string) => void;
  onAddSub: () => void;
  onToggleDone: () => void;
}

function useDetailMenuItems(opts: DetailMenuOptions): Action[] {
  const { t } = useTranslation("tasks");
  const { card, members, forms } = opts;

  const handOverChildren: Action[] = members.map((m) => ({
    id: `assign-${m.name}`,
    label: shownName(m.name),
    leading: <Avatar form={forms[m.name]} seed={`${card.group_id}:${m.name}`} size="sm" />,
    meta: m.title || undefined,
    selected: card.assignee === m.name,
    onSelect: () => opts.onHandOver(m.name),
  }));
  if (card.assignee) {
    handOverChildren.push({
      id: "assign-none",
      label: t("unassigned"),
      icon: "close",
      separatorBefore: true,
      onSelect: () => opts.onHandOver(""),
    });
  }

  const menuItems: Action[] = [
    { id: "cite", label: t("cite"), icon: "quote", onSelect: opts.onCite },
    {
      id: "copy",
      label: opts.copiedId ? t("copiedId") : t("copyId"),
      icon: opts.copiedId ? "check" : "copy",
      onSelect: opts.onCopyId,
    },
    { id: "edit", label: t("editTask"), icon: "edit", disabled: opts.bodyMissing, onSelect: opts.onEdit },
    {
      id: "handover",
      label: t("handOver"),
      icon: "person",
      disabled: members.length === 0 && !card.assignee,
      children: handOverChildren,
    },
  ];
  if (!card.parent) {
    menuItems.push({ id: "add-sub", label: t("newSubtask"), icon: "add", onSelect: opts.onAddSub });
  }
  if (!opts.hasKids) {
    menuItems.push({
      id: "toggle-status",
      label: opts.done ? t("reopen") : t("complete"),
      icon: opts.done ? "retry" : "check",
      separatorBefore: true,
      disabled: opts.moving,
      onSelect: opts.onToggleDone,
    });
  }
  return menuItems;
}

interface TaskMetaLineProps {
  card: Card;
  parentCard: Card | undefined;
  owner: Teammate | undefined;
  forms: Record<string, string>;
  busy: Set<string>;
  done: boolean;
  tone: string;
  state: string;
  /** In progress, and nothing holds it up. */
  runs: boolean;
  sole: boolean;
}

/** What the member does at the task right now, as in the list and on the map. It reads the one member itself, so that a
 *  step of theirs draws nothing but this line. */
function TaskNow({ card, sole }: { card: Card; sole: boolean }) {
  const { m, here } = useAtTask(card, sole);
  return (
    here && (
      <p className="task-step">
        <ActionLine action={currentAction(m)} live />
      </p>
    )
  );
}

function TaskMetaLine({ card, parentCard, owner, forms, busy, done, tone, state, runs, sole }: TaskMetaLineProps) {
  const { t } = useTranslation(["tasks", "app"]);
  const { here } = useAtTask(card, sole);
  return (
    <div className="task-meta-line">
      <span className={`state-word ${tone}`}>{runs && here ? t("app:flatPlan.status.run") : state}</span>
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
          <span className="none">{t("nobody")}</span>
        </span>
      )}
    </div>
  );
}

interface TaskSubtasksSectionProps {
  kids: Card[];
  cards: Card[];
  members: Teammate[];
  forms: Record<string, string>;
  busy: Set<string>;
  failures: FailedTask[];
  retrying: Set<number>;
}

function TaskSubtasksSection({ kids, cards, members, forms, busy, failures, retrying }: TaskSubtasksSectionProps) {
  const { t } = useTranslation(["tasks", "common"]);
  const kidsOpen = useMemo(() => kids.filter((k) => k.status !== "done"), [kids]);
  const kidsDone = useMemo(() => kids.filter((k) => stageOf(k) === "done"), [kids]);
  const kidsDropped = useMemo(() => kids.filter((k) => stageOf(k) === "dropped"), [kids]);
  const [openShown, openMore] = usePart(kidsOpen, SUBTASKS);
  const [doneShown, doneMore] = usePart(kidsDone, SUBTASKS);
  const [droppedShown, droppedMore] = usePart(kidsDropped, SUBTASKS);
  const [doneOpen, setDoneOpen] = useState(false);
  const [droppedOpen, setDroppedOpen] = useState(false);

  const kidRow = (k: Card) => {
    const f = failures.find((x) => x.card === k.id);
    return (
      <TaskRow
        key={k.id}
        card={k}
        cards={cards}
        members={members}
        forms={forms}
        busy={busy}
        failed={!!f && !f.retry}
        autoRetry={f?.retry?.at}
        retrying={retrying.has(k.id)}
      />
    );
  };

  return (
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
  );
}

function useTaskDetailActions(card: Card) {
  const api = useStore((s) => s.api)!;
  const [moving, setMoving] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  useEffect(() => {
    if (!copiedId) return;
    const id = window.setTimeout(() => setCopiedId(false), 1500);
    return () => clearTimeout(id);
  }, [copiedId]);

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

  return { moving, copiedId, move, handOver, cite, copyId };
}

function useTaskFailures(card: Card) {
  // (as text: a new object each time would draw the page again)
  const failed = useStore((s) => JSON.stringify(failedTasks(s, card.group_id)));
  const failures = useMemo(() => JSON.parse(failed) as FailedTask[], [failed]);
  const retrying = useStore((s) => !!card.assignee && retryingCard(s, card.group_id, card.assignee) === card.id);
  const retryingKidsText = useStore((s) =>
    JSON.stringify(
      (s.members[card.group_id] ?? EMPTY).flatMap((m) => {
        const id = retryingCard(s, card.group_id, m.name);
        return id != null ? [id] : [];
      }),
    ),
  );
  const retryingKids = useMemo(() => new Set(JSON.parse(retryingKidsText) as number[]), [retryingKidsText]);
  return { failures, retrying, retryingKids };
}

function useTaskAsks(card: Card) {
  const api = useStore((s) => s.api);
  const storeAsks = useStore((s) => s.asks[card.group_id]);
  const [fetchedAsks, setFetchedAsks] = useState<{ groupId: number; list: Message[] } | null>(null);
  const needsAsks =
    storeAsks === undefined && card.status !== "done" && (card.asks != null || card.flags.includes("needs"));
  useEffect(() => {
    if (!needsAsks || !api?.asks) return;
    let alive = true;
    void api
      .asks(card.group_id)
      .then((list) => {
        if (alive) setFetchedAsks({ groupId: card.group_id, list });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api, card.group_id, needsAsks]);
  const asksLoaded = storeAsks !== undefined || fetchedAsks?.groupId === card.group_id;
  const asks = storeAsks ?? (fetchedAsks?.groupId === card.group_id ? fetchedAsks.list : EMPTY);
  return { asks, asksLoaded };
}

/** How the task stands, in a word, and whether it is in progress with nothing in its way. */
function useStateWord(
  card: Card,
  {
    retrying,
    failedTurn,
    flag,
    openKind,
    tone,
  }: { retrying: boolean } & Pick<ReturnType<typeof taskPresentation>, "failedTurn" | "flag" | "openKind" | "tone">,
) {
  const { t } = useTranslation(["tasks", "common", "chat"]);
  const stage = stageOf(card);
  if (retrying) return { runs: false, state: t("chat:notice.retrying"), stateTone: "doing" };
  if (failedTurn?.retry) return { runs: false, state: triesAgainText(failedTurn.retry.at), stateTone: "" };
  if (flag) return { runs: false, state: t(`common:flag.${flag}`), stateTone: tone };
  if (openKind) return { runs: false, state: t(`open.${openKind}`), stateTone: tone };
  return { runs: stage === "doing", state: t(`common:stage.${stage}`), stateTone: tone };
}

function useTaskEditorState(card: Card) {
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
  return { edit, write, stopEdit, startEdit };
}

export function TaskDetail({ card }: { card: Card }) {
  const { t } = useTranslation(["tasks", "common", "chat"]);
  const cards = useStore((s) => s.cards[card.group_id] ?? EMPTY);
  const members = useTeam(card.group_id);
  const messages = useStore((s) => s.messages[card.group_id] ?? EMPTY);
  const { asks, asksLoaded } = useTaskAsks(card);
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const busy = useMemo(
    () => new Set(members.filter((m) => m.status === "working").map((m) => `${card.group_id}:${m.name}`)),
    [members, card.group_id],
  );
  const kids = useMemo(() => subtasks(card, cards), [cards, card]);
  const parentCard = useMemo(
    () => (card.parent ? cards.find((c) => c.id === card.parent) : undefined),
    [cards, card.parent],
  );
  const owner = members.find((m) => m.name === card.assignee);

  const [addingSub, setAddingSub] = useState(false);
  const { edit, write, stopEdit, startEdit } = useTaskEditorState(card);

  const { bodyMissing, bodyErr, retryBody } = useCardBodyLoader(card);
  const { moving, copiedId, move, handOver, cite, copyId } = useTaskDetailActions(card);

  const { failures, retrying, retryingKids } = useTaskFailures(card);
  const presentation = useMemo(
    () =>
      taskPresentation(
        card,
        messages,
        asks,
        failures.find((f) => f.card === card.id),
      ),
    [card, messages, asks, failures],
  );
  const { done, dropped, waiting, shownOutcome, shownCheckpoints, hasFacts, hasHolds, flag, openKind, tone } =
    presentation;
  const displayBody = useMemo(
    () => stripShownFacts(card.body, { outcome: shownOutcome, checkpoints: shownCheckpoints }),
    [card.body, shownOutcome, shownCheckpoints],
  );
  const hasOtherContent = hasHolds || hasFacts || kids.length > 0 || !!(card.dropped && dropped) || done;

  const menuItems = useDetailMenuItems({
    card,
    members,
    forms,
    hasKids: kids.length > 0,
    done,
    bodyMissing,
    copiedId,
    moving,
    onCite: cite,
    onCopyId: copyId,
    onEdit: startEdit,
    onHandOver: (assignee) => void handOver(assignee),
    onAddSub: () => setAddingSub(true),
    onToggleDone: () => void move(done ? "doing" : "done"),
  });

  const sole = useMemo(() => solesOf(cards).has(card.id), [cards, card.id]);
  const { runs, state, stateTone } = useStateWord(card, {
    retrying: retrying && !done,
    failedTurn: presentation.failedTurn,
    flag,
    openKind,
    tone,
  });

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
        <TaskMetaLine
          card={card}
          parentCard={parentCard}
          owner={owner}
          forms={forms}
          busy={busy}
          done={done}
          tone={stateTone}
          state={state}
          runs={runs}
          sole={sole}
        />
      }
    >
      <div className="task-view" data-task={card.id}>
        {runs && !edit && <TaskNow card={card} sole={sole} />}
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
          members={members}
          messages={messages}
          asks={asks}
          asksLoaded={asksLoaded}
          names={names}
          presentation={presentation}
          state={state}
          displayBody={displayBody}
          bodyMissing={bodyMissing}
          bodyErr={bodyErr}
          retryBody={retryBody}
          hasOtherContent={hasOtherContent}
          editing={!!edit}
          onJumpToMessage={(messageId, chat = card.group_id) => void goTo(chat, messageId)}
        >
          {kids.length > 0 && (
            <TaskSubtasksSection
              kids={kids}
              cards={cards}
              members={members}
              forms={forms}
              busy={busy}
              failures={failures}
              retrying={retryingKids}
            />
          )}
        </TaskReader>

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
