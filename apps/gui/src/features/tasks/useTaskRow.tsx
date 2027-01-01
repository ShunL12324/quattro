// What every row of a task can do, wherever it stands: F2 renames it in place, a right click or Shift+F10 opens its
// menu (open, rename, hand over, complete, cite), and a row pointed at comes into view.
import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import { type Card, errorText } from "../../lib/api";
import { focusComposer, goTo } from "../../lib/focus";
import { shownName } from "../../lib/format";
import { actions, type Teammate, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { TaskRenameForm } from "./TaskRenameForm";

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
    { id: "rename", label: t("rename"), icon: "edit", key: "F2", onSelect: opts.onRename },
  ];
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

/** `hidden`: subtasks it stands for in the list. `form` stands in the row's place while its title is changed; `menu` goes at the end of the row. */
export function useTaskRow(card: Card, members: Teammate[], forms: Record<string, string>, hidden?: Card[]) {
  const { t } = useTranslation("tasks");
  const ref = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const marked = useStore((s) => s.openCard === card.id || !!hidden?.some((k) => k.id === s.openCard));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  useScrollMarkedRow(ref, marked);
  const rename = useTaskRowRename(card, button, () => setMenu(null));
  const { handOver, toggleDone, cite } = useTaskRowActions();
  const items = useRowMenuItems({
    target: menu ? card : undefined,
    members,
    forms,
    onRename: rename.startRename,
    onHandOver: (target, assignee) => void handOver(target, assignee),
    onToggleDone: (target) => void toggleDone(target),
    onCite: cite,
  });
  return {
    ref,
    button,
    marked,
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
    menu: menu && (
      <ContextMenu
        label={t("moreActions")}
        items={items}
        pos={menu}
        onClose={(refocus) => {
          setMenu(null);
          if (refocus) button.current?.focus({ preventScroll: true });
        }}
      />
    ),
    onContextMenu: (e: MouseEvent) => {
      if (rename.renaming) return;
      e.preventDefault();
      // (a subtask's row stands inside its parent's)
      e.stopPropagation();
      setMenu({ x: e.clientX, y: e.clientY });
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "F2") {
        e.preventDefault();
        rename.startRename();
      } else if (isContextMenuKey(e)) {
        e.preventDefault();
        setMenu(anchorFromElement(e.currentTarget));
      }
    },
  };
}
