// A card on the board (Silver `.task-card`): progress ring or done glyph, title, compact flags
// (受阻 / 待你决定 / 等 #N), subtask ratio, and 24px assignee portrait. In-progress parents list
// their open subtasks directly beneath with SVG tree lines (`.task-children` + `.tree-joint`).
// Press F2 to rename inline, or right-click a task or subtask for quick actions (rename, hand over, complete, cite).
import { type FormEvent, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card, errorText } from "../../lib/api";
import { cardStanding, stageOf, subtasks } from "../../lib/cards";
import { focusComposer, goTo } from "../../lib/focus";
import { shownName } from "../../lib/format";
import { actions, type Teammate, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { TaskRing, TreeJoint } from "./TaskRing";
import { toneOf } from "./tone";
import { usePart } from "./usePart";

/** A row lists this many open subtasks at a time. */
const SUBTASKS = 20;

interface RowMenuState {
  cardId: number;
  pos: { x: number; y: number };
  returnEl: HTMLButtonElement | null;
}

function useScrollMarkedRow(ref: RefObject<HTMLElement | null>, marked: boolean) {
  // a card pointed at (left its detail, or named elsewhere) comes into view; skip Activity reconnects
  // when returning to the tab with the same card already marked (#561)
  const wasMarked = useRef(false);
  useEffect(() => {
    const row = ref.current;
    let laid: ResizeObserver | undefined;
    if (marked && !wasMarked.current && row) {
      const show = () => {
        // far down a long list it is there at once: a glide would take as long as the mark stays
        const near = Math.abs(row.getBoundingClientRect().top) < 2 * window.innerHeight;
        row.scrollIntoView({ block: "nearest", behavior: near ? "smooth" : "auto" });
      };
      if (row.getClientRects().length) show();
      else {
        // the panel was folded for the page (panel/pages.ts): once it is back, and its list where it was (Pane)
        laid = new ResizeObserver(() => {
          if (!row.getClientRects().length) return;
          laid?.disconnect();
          show();
        });
        laid.observe(row);
      }
    }
    wasMarked.current = marked;
    return () => laid?.disconnect();
  }, [ref, marked]);
}

interface RowMenuOptions {
  target: Card | undefined;
  parentId: number;
  members: Teammate[];
  forms: Record<string, string>;
  onRename: () => void;
  onHandOver: (target: Card, assignee: string) => void;
  onToggleDone: (target: Card) => void;
  onCite: (target: Card) => void;
}

function useRowMenuItems(opts: RowMenuOptions): Action[] {
  const { t } = useTranslation("tasks");
  const { target, members, forms } = opts;
  if (!target) return [];

  const targetIsParent = target.id === opts.parentId;
  const targetDone = target.status === "done";
  const targetHasKids = (target.children?.length ?? 0) > 0;
  const handOverChildren: Action[] = members.map((m) => ({
    id: `assign-${m.name}`,
    label: shownName(m.name),
    meta: m.title || undefined,
    leading: <Avatar form={forms[m.name]} seed={`${target.group_id}:${m.name}`} size="sm" />,
    selected: target.assignee === m.name,
    onSelect: () => opts.onHandOver(target, m.name),
  }));
  if (target.assignee) {
    handOverChildren.push({
      id: "assign-none",
      label: t("unassigned"),
      icon: "close",
      separatorBefore: true,
      onSelect: () => opts.onHandOver(target, ""),
    });
  }

  const items: Action[] = [
    { id: "open", label: t("openDetail"), icon: "tasks", onSelect: () => actions.openCard(target.id) },
  ];
  if (targetIsParent) {
    items.push({ id: "rename", label: t("rename"), icon: "edit", key: "F2", onSelect: opts.onRename });
  }
  items.push({
    id: "handover",
    label: t("handOver"),
    icon: "person",
    disabled: members.length === 0 && !target.assignee,
    children: handOverChildren,
  });
  if (!targetHasKids) {
    items.push({
      id: "toggle-status",
      label: targetDone ? t("reopen") : t("complete"),
      icon: targetDone ? "retry" : "check",
      separatorBefore: true,
      onSelect: () => opts.onToggleDone(target),
    });
  }
  items.push({
    id: "cite",
    label: t("cite"),
    icon: "quote",
    separatorBefore: targetHasKids,
    onSelect: () => opts.onCite(target),
  });
  return items;
}

interface TaskRenameFormProps {
  draft: string;
  renameErr: string | null;
  saving: boolean;
  onDraftChange: (value: string) => void;
  onCommit: (e?: FormEvent) => void;
  onCancel: () => void;
}

function TaskRenameForm({ draft, renameErr, saving, onDraftChange, onCommit, onCancel }: TaskRenameFormProps) {
  const { t } = useTranslation(["tasks", "common"]);
  return (
    <form className="rename" data-state={renameErr ? "error" : "idle"} onSubmit={onCommit}>
      <input
        aria-label={t("titleLabel")}
        autoFocus
        maxLength={120}
        value={draft}
        disabled={saving}
        aria-invalid={renameErr ? "true" : undefined}
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <button
        type="submit"
        className="tool mini"
        disabled={saving}
        aria-label={t("common:action.save")}
        {...tip(t("common:action.save"))}
      >
        <Icon name="check" size={15} />
      </button>
      <button
        type="button"
        className="tool mini"
        disabled={saving}
        aria-label={t("common:action.cancel")}
        {...tip(t("common:action.cancel"))}
        onClick={onCancel}
      >
        <Icon name="close" size={14} />
      </button>
      {renameErr && (
        <small className="name-error" role="alert">
          {renameErr}
        </small>
      )}
    </form>
  );
}

interface TaskRowBodyProps {
  card: Card;
  cards: Card[];
  forms: Record<string, string>;
  rowBtnRef: RefObject<HTMLButtonElement | null>;
  done: boolean;
  dropped: boolean;
  isSelected: boolean;
  isRunning: boolean;
  ringPercent: number;
  owner: string;
  waiting: number[];
  kidsDone: number;
  kidsAll: number;
  onStartRename: () => void;
  onOpenMenu: (menu: RowMenuState) => void;
}

function TaskRowBody({
  card,
  cards,
  forms,
  rowBtnRef,
  done,
  dropped,
  isSelected,
  isRunning,
  ringPercent,
  owner,
  waiting,
  kidsDone,
  kidsAll,
  onStartRename,
  onOpenMenu,
}: TaskRowBodyProps) {
  return (
    <button
      ref={rowBtnRef}
      type="button"
      className={`task-body ${dropped ? "two" : ""}`}
      aria-current={isSelected ? "page" : undefined}
      onClick={() => actions.openCard(card.id)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "F2") {
          e.preventDefault();
          onStartRename();
        } else if (isContextMenuKey(e)) {
          e.preventDefault();
          onOpenMenu({ cardId: card.id, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
        }
      }}
      {...tip([`#${card.id} ${card.title}`, owner].filter(Boolean).join(" · "))}
    >
      <span className="task-ring-box" aria-hidden="true">
        {done ? (
          <Icon name={dropped ? "close" : "done"} size={16} />
        ) : (
          <TaskRing
            percent={ringPercent}
            size={16}
            tone={toneOf(card)}
            waiting={cardStanding(card) === "boss"}
            running={isRunning}
          />
        )}
      </span>
      {dropped ? (
        <span className="finished-copy">
          <span className="task-title clip">{card.title}</span>
          <small className="clip">{card.dropped}</small>
        </span>
      ) : (
        <span className="task-title clip fill">{card.title}</span>
      )}
      <TaskFlags card={card} waiting={waiting} cards={cards} />
      {kidsAll > 0 && (
        <small className="task-count">
          {kidsDone}/{kidsAll}
        </small>
      )}
      <span className="task-owner">
        {card.assignee && <small>{shownName(card.assignee)}</small>}
        {card.assignee && <Avatar form={forms[card.assignee]} seed={`${card.group_id}:${card.assignee}`} />}
      </span>
    </button>
  );
}

interface ChildTaskRowProps {
  kid: Card;
  parentGroupId: number;
  cards: Card[];
  forms: Record<string, string>;
  busy: Set<string>;
  currentId: number | null;
  onOpenMenu: (menu: RowMenuState) => void;
}

function ChildTaskRow({ kid, parentGroupId, cards, forms, busy, currentId, onOpenMenu }: ChildTaskRowProps) {
  const { t } = useTranslation(["tasks", "common"]);
  const kDone = kid.status === "done";
  const kRunning = kid.status === "doing" && !!kid.assignee && busy.has(`${kid.group_id}:${kid.assignee}`);
  const kOwner = kid.assignee ? shownName(kid.assignee) : t("unassigned");

  return (
    <div
      className="child-task-row"
      data-sub={kid.id}
      data-done={kDone}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const btn = e.currentTarget.querySelector<HTMLButtonElement>(".child-task");
        onOpenMenu({ cardId: kid.id, pos: { x: e.clientX, y: e.clientY }, returnEl: btn });
      }}
    >
      <TreeJoint span={13} />
      <button
        type="button"
        className="child-task"
        aria-current={currentId === kid.id ? "page" : undefined}
        aria-label={t("subtaskLabel", {
          title: kid.title,
          state: [t(`common:stage.${kid.status}`), ...kid.flags.map((f) => t(`common:flag.${f}`))].join(
            t("common:listSeparator"),
          ),
          owner: kOwner,
        })}
        onClick={() => actions.openCard(kid.id)}
        onKeyDown={(e) => {
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          onOpenMenu({ cardId: kid.id, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
        }}
      >
        <span className="child-ring" aria-hidden="true">
          {kDone ? (
            <Icon name="done" size={16} />
          ) : (
            <TaskRing
              size={16}
              percent={kid.status === "doing" ? 50 : 0}
              tone={toneOf(kid)}
              waiting={cardStanding(kid) === "boss"}
              running={kRunning}
            />
          )}
        </span>
        <span className="clip fill">{kid.title}</span>
        <TaskFlags card={kid} waiting={kid.waiting_on ?? []} cards={cards} />
        {kid.assignee && <span className="assignee">{shownName(kid.assignee)}</span>}
        {kid.assignee && <Avatar form={forms[kid.assignee]} seed={`${parentGroupId}:${kid.assignee}`} size="sm" />}
      </button>
    </div>
  );
}

function useTaskRowRename(card: Card, rowBtnRef: RefObject<HTMLButtonElement | null>, clearMenu: () => void) {
  const { t } = useTranslation("tasks");
  const api = useStore((s) => s.api);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(card.title);
  const [renameErr, setRenameErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const startRename = () => {
    clearMenu();
    setDraft(card.title);
    setRenameErr(null);
    setRenaming(true);
  };

  const commitRename = async (e?: FormEvent) => {
    e?.preventDefault();
    const title = draft.trim();
    if (!title) {
      setRenameErr(t("titleRequired"));
      return;
    }
    if (title === card.title) {
      setRenaming(false);
      requestAnimationFrame(() => rowBtnRef.current?.focus({ preventScroll: true }));
      return;
    }
    if (!api || saving) return;
    setSaving(true);
    try {
      await api.updateCard(card.group_id, card.id, { title });
      setRenaming(false);
      requestAnimationFrame(() => rowBtnRef.current?.focus({ preventScroll: true }));
    } catch (err) {
      actions.fail(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const cancelRename = () => {
    setRenaming(false);
    setRenameErr(null);
    requestAnimationFrame(() => rowBtnRef.current?.focus({ preventScroll: true }));
  };

  const updateDraft = (value: string) => {
    setDraft(value);
    if (renameErr) setRenameErr(null);
  };

  return { renaming, draft, renameErr, saving, startRename, commitRename, cancelRename, updateDraft };
}

function useTaskRowActions() {
  const api = useStore((s) => s.api);

  const handOver = async (target: Card, assignee: string) => {
    if (!api) return;
    try {
      await api.updateCard(target.group_id, target.id, { assignee });
    } catch (err) {
      actions.fail(errorText(err));
    }
  };

  const toggleDone = async (target: Card) => {
    if (!api || (target.children?.length ?? 0) > 0) return;
    try {
      await api.updateCard(target.group_id, target.id, { status: target.status === "done" ? "doing" : "done" });
    } catch (err) {
      actions.fail(errorText(err));
    }
  };

  const cite = (target: Card) => {
    actions.draft(target.group_id, (d) => {
      const sep = d.text && !/\s$/.test(d.text) ? " " : "";
      return { text: `${d.text}${sep}#card-${target.id} ` };
    });
    void goTo(target.group_id).then((arrived) => {
      if (arrived) requestAnimationFrame(focusComposer);
    });
  };

  return { handOver, toggleDone, cite };
}

export function TaskRow({
  card,
  cards,
  members,
  forms,
  busy,
}: {
  card: Card;
  cards: Card[];
  members: Teammate[];
  forms: Record<string, string>;
  /** Members working now (`<group>:<name>`). */
  busy: Set<string>;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const marked = useStore((s) => s.openCard === card.id);
  const currentId = useStore((s) => s.taskDetail);
  const ref = useRef<HTMLElement>(null);
  const rowBtnRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<RowMenuState | null>(null);

  const done = card.status === "done";
  const dropped = stageOf(card) === "dropped";
  const kids = useMemo(() => subtasks(card, cards), [cards, card]);
  const kidsDone = kids.filter((k) => stageOf(k) === "done").length;
  const kidsAll = kids.filter((k) => stageOf(k) !== "dropped").length;
  const open = kids.filter((k) => k.status !== "done");
  const [openShown, openMore] = usePart(open, SUBTASKS);
  const owner = card.assignee ? shownName(card.assignee) : t("unassigned");
  const waiting = done ? [] : (card.waiting_on ?? []);
  const isSelected = currentId === card.id;
  const isRunning = card.status === "doing" && !!card.assignee && busy.has(`${card.group_id}:${card.assignee}`);

  useScrollMarkedRow(ref, marked);
  const rename = useTaskRowRename(card, rowBtnRef, () => setMenu(null));
  const { handOver, toggleDone, cite } = useTaskRowActions();

  const menuTarget = menu ? (menu.cardId === card.id ? card : kids.find((k) => k.id === menu.cardId)) : undefined;
  const menuItems = useRowMenuItems({
    target: menuTarget,
    parentId: card.id,
    members,
    forms,
    onRename: rename.startRename,
    onHandOver: (target, assignee) => void handOver(target, assignee),
    onToggleDone: (target) => void toggleDone(target),
    onCite: cite,
  });

  const ringPercent = kidsAll > 0 ? (kidsDone / kidsAll) * 100 : card.status === "doing" ? 50 : 0;

  return (
    <article
      ref={ref}
      id={`task-${card.id}`}
      data-task={card.id}
      className={`task-card ${done ? "done" : ""} ${marked ? "marked" : ""}`}
      onContextMenu={(e) => {
        if (rename.renaming) return;
        if ((e.target as HTMLElement).closest(".child-task-row")) return;
        e.preventDefault();
        setMenu({ cardId: card.id, pos: { x: e.clientX, y: e.clientY }, returnEl: rowBtnRef.current });
      }}
    >
      {rename.renaming ? (
        <TaskRenameForm
          draft={rename.draft}
          renameErr={rename.renameErr}
          saving={rename.saving}
          onDraftChange={rename.updateDraft}
          onCommit={(e) => void rename.commitRename(e)}
          onCancel={rename.cancelRename}
        />
      ) : (
        <TaskRowBody
          card={card}
          cards={cards}
          forms={forms}
          rowBtnRef={rowBtnRef}
          done={done}
          dropped={dropped}
          isSelected={isSelected}
          isRunning={isRunning}
          ringPercent={ringPercent}
          owner={owner}
          waiting={waiting}
          kidsDone={kidsDone}
          kidsAll={kidsAll}
          onStartRename={rename.startRename}
          onOpenMenu={setMenu}
        />
      )}

      {open.length > 0 && !done && (
        <div className="task-children" role="group" aria-label={t("subtasksOf", { title: card.title })}>
          {openShown.map((k) => (
            <ChildTaskRow
              key={k.id}
              kid={k}
              parentGroupId={card.group_id}
              cards={cards}
              forms={forms}
              busy={busy}
              currentId={currentId}
              onOpenMenu={setMenu}
            />
          ))}
        </div>
      )}
      {!done && openMore}

      {menu && menuTarget && (
        <ContextMenu
          label={t("moreActions")}
          items={menuItems}
          pos={menu.pos}
          onClose={(refocus) => {
            const targetEl = menu.returnEl;
            setMenu(null);
            if (refocus) targetEl?.focus({ preventScroll: true });
          }}
        />
      )}
    </article>
  );
}

/** Compact inline flags on a task or subtask row (blocked / needs boss / waiting on cards). */
export function TaskFlags({ card, waiting, cards }: { card: Card; waiting: number[]; cards?: Card[] }) {
  const { t } = useTranslation(["tasks", "common"]);
  const sep = t("common:listSeparator");
  const done = card.status === "done";
  const blocked = !done && card.flags.includes("blocked");
  const fullWait = (id: number) => {
    const target = cards?.find((c) => c.id === id);
    return target ? `#${id} ${target.title}` : `#${id}`;
  };
  return (
    <>
      {cardStanding(card) === "boss" && <small className="task-flag warn">{t("common:flag.needs")}</small>}
      {blocked && <small className="task-flag bad">{t("common:flag.blocked")}</small>}
      {card.open && !done && !(blocked && card.open.kind === "problem") && (
        <small
          className={`task-flag ${card.open.kind === "problem" ? "bad" : card.open.kind === "question" ? "warn" : "dim"}`}
        >
          {t(`open.${card.open.kind}`)}
        </small>
      )}
      {waiting.length > 0 && (
        <small className="task-flag dim" {...tip(t("waitsOnTitle", { ids: waiting.map(fullWait).join(sep) }))}>
          {t("waitsOn", { ids: waiting.map((id) => `#${id}`).join(sep) })}
        </small>
      )}
    </>
  );
}
