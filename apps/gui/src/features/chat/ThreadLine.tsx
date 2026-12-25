// Where a thread is the task: the line in the header, under its title, that says what it is for (goal), who answers
// for it (owner), how it stands (state) and how far it is (its steps, in the side panel).
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { errorText, sibling } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { shownName } from "../../lib/format";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { stateOf, threadTasks, threadTitle } from "../../lib/threads";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";

export function ThreadLine({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["app", "common"]);
  const g = useStore((s) => s.groups.find((x) => x.id === groupId));
  const members = useTeam(groupId);
  const forms = useForms(members);
  const ask = useStore((s) => s.asks[groupId]?.[0]?.id);
  const groups = useStore((s) => s.groups);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const ownerButton = useRef<HTMLButtonElement>(null);
  if (!g?.work || g.project === undefined || g.draft || !threadTasks(groups, groupId)) return null;

  const { goal, owner, steps, waiting_on } = g.work;
  const progress = t("threads.steps", steps);
  const state = stateOf(g);
  const closed = state === "done";
  const save = (patch: { goal?: string; owner?: string }) =>
    void getState()
      .api?.updateWork(groupId, patch)
      .catch((e: unknown) => actions.fail(errorText(e)));
  const titles = (ids: number[]) =>
    ids
      .flatMap((id) => groups.find((x) => x.id === sibling(groupId, id)) ?? [])
      .map(threadTitle)
      .join(t("common:listSeparator"));
  const waitsOn = state === "waits" ? titles(waiting_on) : "";
  const owners: Action[] = members.map((m) => ({
    id: m.name,
    label: shownName(m.name),
    meta: m.title || undefined,
    leading: <Avatar form={forms[m.name]} seed={`${groupId}:${m.name}`} size="sm" />,
    selected: m.name === owner,
    onSelect: () => m.name !== owner && save({ owner: m.name }),
  }));
  const word = waitsOn ? t("threads.waitsOn", { threads: waitsOn }) : t(`threads.state.${state}`);

  const said = closed ? g.result || goal : goal;

  return (
    <section className="thread-line" aria-label={t("threads.about")}>
      {closed && <Icon name="done" size={15} />}
      {editing ? (
        <GoalField
          goal={goal}
          onDone={(next) => {
            setEditing(false);
            if (next !== null && next !== goal) save({ goal: next });
          }}
        />
      ) : (
        <button
          type="button"
          className={`thread-goal clip fill${said ? "" : " unset"}`}
          disabled={closed}
          {...tip(said || t("threads.goalHelp"))}
          onClick={() => setEditing(true)}
        >
          {said || t("threads.goalUnset")}
        </button>
      )}
      {steps.total > 0 && (
        <button
          type="button"
          className="thread-steps"
          aria-label={progress}
          {...tip(progress, { clipped: true })}
          onClick={showSteps}
        >
          <span className="thread-steps-long clip">{progress}</span>
          <span className="thread-steps-short">
            {steps.done}/{steps.total}
          </span>
        </button>
      )}
      <button
        ref={ownerButton}
        type="button"
        className="thread-owner"
        disabled={closed}
        aria-haspopup="menu"
        aria-label={t("threads.owner", { name: shownName(owner) })}
        {...tip(t("threads.owner", { name: shownName(owner) }))}
        onClick={(e) => setMenu(anchorFromElement(e.currentTarget))}
      >
        <Avatar form={forms[owner]} seed={`${groupId}:${owner}`} size="sm" working={state === "working"} />
        <span className="clip">{shownName(owner)}</span>
      </button>
      {state === "asks" && ask !== undefined ? (
        <button type="button" className="thread-state" data-state={state} onClick={() => void goTo(groupId, ask)}>
          {word}
        </button>
      ) : (
        <span className="thread-state clip" data-state={state} {...tip(word, { clipped: true })}>
          {word}
        </span>
      )}
      {menu && (
        <ContextMenu
          label={t("threads.changeOwner")}
          items={owners}
          pos={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) ownerButton.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </section>
  );
}

/** The thread's cards, in the side panel. */
function showSteps() {
  if (!getState().panelOpen) actions.togglePanel();
  actions.showTab("tasks");
}

/** Enter or leaving the field keeps the goal, Escape does not (`null`). */
function GoalField({ goal, onDone }: { goal: string; onDone: (goal: string | null) => void }) {
  const { t } = useTranslation("app");
  const [text, setText] = useState(goal);
  const left = useRef(false);
  const leave = (keep: boolean) => {
    if (left.current) return;
    left.current = true;
    onDone(keep ? text.trim() : null);
  };
  return (
    <input
      className="thread-goal-field fill"
      autoFocus
      maxLength={300}
      value={text}
      aria-label={t("threads.goal")}
      placeholder={t("threads.goalUnset")}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => leave(true)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
        e.preventDefault();
        e.stopPropagation();
        leave(e.key === "Enter");
      }}
    />
  );
}
