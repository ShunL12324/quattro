// A task unfolded in its row of the list (TaskShell.tsx): who has it and how it stands, then what there is to read:
// what holds it up, its outcome, checkpoints and result, the start of its description, the way to its question or failure
// in the chat, its subtasks, linked tasks, related messages and its record.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Card, type Message } from "../../lib/api";
import { stageOf, subtasks } from "../../lib/cards";
import { type FailedTask, failedTasks, retryingCard } from "../../lib/failed";
import { goToTask } from "../../lib/focus";
import { namedWhen, shownName, triesAgainText } from "../../lib/format";
import { actions, EMPTY, findCard, type Teammate, useStore, useTeam } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { useKept } from "../../ui/kept";
import { QuietLine } from "../../ui/QuietLine";
import { Unfold } from "../../ui/Unfold";
import { currentAction } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { useAtTask } from "./atTask";
import { stripShownFacts } from "./facts";
import { taskPresentation } from "./presentation";
import { SubtaskRow } from "./SubtaskRow";
import { type TaskEdit, TaskEditor } from "./TaskEditor";
import { TaskRecord, TaskRelated } from "./TaskHistory";
import { CardLinks } from "../work/TaskLinks";
import { TaskReader } from "./TaskReader";
import { usePart } from "../../ui/usePart";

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

interface TaskSubtasksSectionProps {
  parent: number;
  kids: Card[];
  cards: Card[];
  members: Teammate[];
  forms: Record<string, string>;
  busy: Set<string>;
  failures: FailedTask[];
  retrying: Set<number>;
}

function TaskSubtasksSection({
  parent,
  kids,
  cards,
  members,
  forms,
  busy,
  failures,
  retrying,
}: TaskSubtasksSectionProps) {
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
      <SubtaskRow
        key={k.id}
        card={k}
        from={parent}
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

function useTaskFailures(card: Card) {
  // (as text: a new object each time would draw the row again)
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
  return storeAsks ?? (fetchedAsks?.groupId === card.group_id ? fetchedAsks.list : EMPTY);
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

/** All of how a task stands, for the line under its name and for what is unfolded. */
function useOpenTask(card: Card) {
  const messages = useStore((s) => s.messages[card.group_id] ?? EMPTY);
  const asks = useTaskAsks(card);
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
  const word = useStateWord(card, { retrying: retrying && !presentation.done, ...presentation });
  return { messages, failures, retryingKids, presentation, ...word };
}

/** The name of an unfolded task, whole, and under it who has it, their job, and how it stands or since when. */
export function OpenHead({ card, sole }: { card: Card; sole: boolean }) {
  const { t } = useTranslation(["tasks", "app"]);
  const { runs, state, stateTone, presentation } = useOpenTask(card);
  const { here } = useAtTask(card, sole);
  const owner = useTeam(card.group_id).find((m) => m.name === card.assignee);
  // in the Main thread: the thread it is in
  const thread = useStore((s) => {
    const own = s.groups.find((g) => g.id === card.group_id);
    return own && own.id !== s.active && own.project === s.active ? threadTitle(own) : "";
  });
  const { done, dropped, flag } = presentation;
  const who = [card.assignee ? shownName(card.assignee) : t("nobody"), owner?.title, thread].filter(Boolean);
  const updated = done && !dropped;
  // (a question or a failure is said by the link to it)
  const said = flag === "needs" || flag === "failed" ? "" : runs && here ? t("app:flatPlan.status.run") : state;
  return (
    <span className="task-copy">
      <span className="task-title">{card.title}</span>
      <small className="task-open-meta">
        {who.join(" · ")}
        {updated ? (
          <>
            {" · "}
            <time dateTime={card.updated_at}>
              {t("facts.updated")} {namedWhen(card.updated_at)}
            </time>
          </>
        ) : (
          said && (
            <>
              {" · "}
              <span className={`state-word ${stateTone}`}>{said}</span>
            </>
          )
        )}
      </small>
    </span>
  );
}

/** Back to the task whose row the link stood in, or up to the parent where that is not right above. */
function WayBack({ card, under }: { card: Card; under: boolean }) {
  const { t } = useTranslation("tasks");
  const from = useStore((s) => findCard(s, s.taskFrom));
  const parent = useStore((s) => findCard(s, card.parent ?? null, card.group_id));
  const back = from && from.id !== card.parent ? from : under ? undefined : parent;
  if (!back) return null;
  return (
    <button
      type="button"
      className="task-way-back"
      aria-label={t("backTo", { title: back.title })}
      onClick={() => void goToTask(back.id, card.id, true)}
    >
      <Icon name="back" size={16} />
      <span className="clip">{back.title}</span>
    </button>
  );
}

/** `under`: it stands under its parent. `wantsEdit`: "Edit" was chosen in its menu. */
export function OpenBody({
  card,
  sole,
  under,
  wantsEdit,
  onEditing,
}: {
  card: Card;
  sole: boolean;
  under: boolean;
  wantsEdit: boolean;
  onEditing: () => void;
}) {
  const cards = useStore((s) => s.cards[card.group_id] ?? EMPTY);
  const members = useTeam(card.group_id);
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const busy = useMemo(
    () => new Set(members.filter((m) => m.status === "working").map((m) => `${card.group_id}:${m.name}`)),
    [members, card.group_id],
  );
  const kids = useMemo(() => subtasks(card, cards), [cards, card]);
  const { edit, write, stopEdit, startEdit } = useTaskEditorState(card);
  const { bodyMissing, bodyErr, retryBody } = useCardBodyLoader(card);
  if (wantsEdit && !bodyMissing && !edit) startEdit();
  useEffect(() => {
    if (wantsEdit && edit) onEditing();
  }, [wantsEdit, edit, onEditing]);

  const { messages, failures, retryingKids, presentation, runs, state } = useOpenTask(card);
  const { waiting, shownOutcome, shownCheckpoints } = presentation;
  const displayBody = useMemo(
    () => stripShownFacts(card.body, { outcome: shownOutcome, checkpoints: shownCheckpoints }),
    [card.body, shownOutcome, shownCheckpoints],
  );

  return (
    <div className="task-view">
      <WayBack card={card} under={under} />
      {runs && !edit && <TaskNow card={card} sole={sole} />}
      {edit && (
        <TaskEditor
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
        names={names}
        presentation={presentation}
        state={state}
        displayBody={displayBody}
        bodyMissing={bodyMissing}
        bodyErr={bodyErr}
        retryBody={retryBody}
        editing={!!edit}
      />
      {kids.length > 0 && (
        <TaskSubtasksSection
          parent={card.id}
          kids={kids}
          cards={cards}
          members={members}
          forms={forms}
          busy={busy}
          failures={failures}
          retrying={retryingKids}
        />
      )}
      <CardLinks card={card} cards={cards} omitWaiting={waiting} busy={busy} />
      <TaskRelated card={card} messages={messages} forms={forms} />
      <TaskRecord card={card} />
    </div>
  );
}
