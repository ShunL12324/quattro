// What every row of a task can do, wherever it stands: a click unfolds it in place and folds it again (Escape too), F2
// renames it, a right click or Shift+F10 opens its menu, and a row pointed at comes into view.
import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import { ms, reduced } from "../../design/motion";
import { type Card, errorText } from "../../lib/api";
import { failedTasks } from "../../lib/failed";
import { focusComposer, goTo } from "../../lib/focus";
import { runError, shownName } from "../../lib/format";
import { actions, getState, type Teammate, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { NewTaskDialog } from "./NewTaskDialog";
import { inPlace, scrollParentOf } from "./scroll";
import { TaskRenameForm } from "./TaskRenameForm";

function useScrollMarkedRow(ref: RefObject<HTMLElement | null>, marked: boolean) {
  // a card pointed at (a link, the palette, the map) comes into view; skip Activity reconnects
  // when returning to the tab with the same card already marked (#561)
  const wasMarked = useRef(false);
  useEffect(() => {
    const row = ref.current;
    let laid: ResizeObserver | undefined;
    if (marked && !wasMarked.current && row) {
      const show = () => {
        // far down a long list it is there at once: a glide would take as long as the mark stays
        const box = row.getBoundingClientRect();
        const near = Math.abs(box.top) < 2 * window.innerHeight && !reduced();
        // (an unfolded one that is taller than the room shows its start)
        const tall = box.height > (scrollParentOf(row)?.clientHeight ?? window.innerHeight);
        row.scrollIntoView({ block: tall ? "start" : "nearest", behavior: near ? "smooth" : "auto" });
      };
      // the part it stands in unfolds for it: once that is done
      const late = row.closest(".unfold:not(.is-open)") ? window.setTimeout(show, ms("shift") + 60) : 0;
      if (late) return () => clearTimeout(late);
      if (row.getClientRects().length) show();
      else {
        // the panel was folded, or on another view: once it is back, and its list where it was (Pane)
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
  card: Card;
  members: Teammate[];
  forms: Record<string, string>;
  open: boolean;
  onRename: () => void;
  onEdit: () => void;
  onAddSub: () => void;
}

/** Everything a task can be told, the same by right click and behind the "…" of an unfolded row. */
function useRowMenuItems({ card, members, forms, open, onRename, onEdit, onAddSub }: RowMenuOptions): () => Action[] {
  const { t } = useTranslation(["tasks", "chat"]);
  const { copiedId, handOver, toggleDone, cite, copyId } = useTaskRowActions(card);
  return () => {
    const done = card.status === "done";
    const hasKids = (card.children?.length ?? 0) > 0;
    const people: Action[] = members.map((m) => ({
      id: `assign-${m.name}`,
      label: shownName(m.name),
      meta: m.title || undefined,
      leading: <Avatar form={forms[m.name]} seed={`${card.group_id}:${m.name}`} size="sm" />,
      selected: card.assignee === m.name,
      onSelect: () => void handOver(m.name),
    }));
    if (card.assignee)
      people.push({
        id: "assign-none",
        label: t("unassigned"),
        icon: "close",
        separatorBefore: true,
        onSelect: () => void handOver(""),
      });
    const items: Action[] = [];
    if (!open)
      items.push({ id: "open", label: t("openDetail"), icon: "tasks", onSelect: () => actions.toggleCard(card.id) });
    items.push(
      { id: "rename", label: t("rename"), icon: "edit", key: "F2", onSelect: onRename },
      { id: "edit", label: t("editTask"), icon: "file", onSelect: onEdit },
      { id: "handover", label: t("handOver"), icon: "person", disabled: !people.length, children: people },
    );
    if (!card.parent) items.push({ id: "add-sub", label: t("newSubtask"), icon: "add", onSelect: onAddSub });
    if (!hasKids)
      items.push({
        id: "toggle-status",
        label: done ? t("reopen") : t("complete"),
        icon: done ? "retry" : "check",
        separatorBefore: true,
        onSelect: () => void toggleDone(),
      });
    items.push(
      { id: "cite", label: t("cite"), icon: "quote", separatorBefore: true, onSelect: cite },
      {
        id: "copy",
        label: copiedId ? t("copiedId") : t("copyId"),
        icon: copiedId ? "check" : "copy",
        meta: `#${card.id}`,
        onSelect: copyId,
      },
    );
    const failed = failedTasks(getState(), card.group_id).find((f) => f.card === card.id);
    if (failed?.run !== undefined)
      items.push({
        id: "log",
        label: t("openLog"),
        icon: "run",
        separatorBefore: true,
        onSelect: () => actions.showMemberLog(failed.member, failed.run, card.group_id),
      });
    if (failed?.error)
      items.push({
        id: "copy-error",
        label: t("chat:notice.copyError"),
        icon: "copy",
        separatorBefore: failed.run === undefined,
        onSelect: () =>
          void navigator.clipboard
            .writeText(runError(failed.error))
            .catch(() => actions.fail(t("chat:message.copyFailed"))),
      });
    return items;
  };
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

function useTaskRowActions(card: Card) {
  const api = useStore((s) => s.api);
  const moving = useRef(false);
  const [copiedId, setCopiedId] = useState(false);
  useEffect(() => {
    if (!copiedId) return;
    const id = window.setTimeout(() => setCopiedId(false), 1500);
    return () => clearTimeout(id);
  }, [copiedId]);

  const handOver = async (assignee: string) => {
    if (!api) return;
    try {
      await api.updateCard(card.group_id, card.id, { assignee });
    } catch (err) {
      actions.fail(errorText(err));
    }
  };

  const toggleDone = async () => {
    if (!api || moving.current) return;
    moving.current = true;
    try {
      await api.updateCard(card.group_id, card.id, { status: card.status === "done" ? "doing" : "done" });
    } catch (err) {
      actions.fail(errorText(err));
    } finally {
      // eslint-disable-next-line require-atomic-updates -- only the call that set it gets here
      moving.current = false;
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

  return { copiedId, handOver, toggleDone, cite, copyId };
}

/** `hidden`: subtasks it stands for in the list. `form` stands in the row's place while its title is changed; `menu`
 *  goes at the end of the row, `items` are what it offers. */
export function useTaskRow(card: Card, members: Teammate[], forms: Record<string, string>, hidden?: Card[]) {
  const { t } = useTranslation("tasks");
  const ref = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const open = useStore((s) => s.taskDetail === card.id);
  const pointed = useStore((s) => s.openCard === card.id);
  const marked = useStore((s) => !!hidden?.some((k) => k.id === s.openCard)) || pointed;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [wantsEdit, setWantsEdit] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  useScrollMarkedRow(ref, marked);
  // who followed a link to it goes on from there: Escape folds it, the arrows scroll it
  useEffect(() => {
    if (pointed && open) button.current?.focus({ preventScroll: true });
  }, [pointed, open]);
  const rename = useTaskRowRename(card, button, () => setMenu(null));
  const toggle = () => {
    setWantsEdit(false);
    // (drawn at once, so the row can be held where it is)
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the height is read right after
    inPlace(ref.current!, () => flushSync(() => actions.toggleCard(card.id)));
  };
  const items = useRowMenuItems({
    card,
    members,
    forms,
    open,
    onRename: rename.startRename,
    onEdit: () => {
      if (!open) toggle();
      setWantsEdit(true);
    },
    onAddSub: () => setAddingSub(true),
  });
  return {
    ref,
    button,
    open,
    marked,
    toggle,
    items,
    wantsEdit,
    onEditing: useCallback(() => setWantsEdit(false), []),
    form: rename.renaming ? (
      <TaskRenameForm
        draft={rename.draft}
        renameErr={rename.renameErr}
        saving={rename.saving}
        onDraftChange={rename.updateDraft}
        onCommit={(e) => void rename.commitRename(e)}
        onCancel={rename.cancelRename}
      />
    ) : null,
    menu: (
      <>
        {menu && (
          <ContextMenu
            label={t("moreActions")}
            items={items()}
            pos={menu}
            onClose={(refocus) => {
              setMenu(null);
              if (refocus) button.current?.focus({ preventScroll: true });
            }}
          />
        )}
        {addingSub && (
          <NewTaskDialog groupId={card.group_id} defaultParent={card.id} onClose={() => setAddingSub(false)} />
        )}
      </>
    ),
    onContextMenu: (e: MouseEvent) => {
      if (rename.renaming) return;
      e.preventDefault();
      // (a subtask's row stands inside its parent's)
      e.stopPropagation();
      setMenu({ x: e.clientX, y: e.clientY });
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.nativeEvent.isComposing || e.defaultPrevented) return;
      if (e.key === "Escape" && open) {
        // (from anywhere in what is unfolded; a field being written in, or a menu, takes it first)
        e.preventDefault();
        e.stopPropagation();
        toggle();
        button.current?.focus({ preventScroll: true });
      } else if (e.target !== button.current) {
        return;
      } else if (e.key === "F2") {
        e.preventDefault();
        rename.startRename();
      } else if (isContextMenuKey(e)) {
        e.preventDefault();
        setMenu(anchorFromElement(button.current));
      }
    },
  };
}
