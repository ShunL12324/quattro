// Inline editor for a task's title and description, keeping unsaved edits across view changes.
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { type Card, errorText } from "../../lib/api";
import { actions, useStore } from "../../lib/store";

/** The title and text being written, and what they were when the writing began. */
export interface TaskEdit {
  title: string;
  body: string;
  from: { title: string; body: string };
}

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll" || p.classList.contains("page-body")) return p;
  }
  return null;
}

export function TaskEditor({
  card,
  edit,
  dirty,
  bodyMissing,
  onWrite,
  onStop,
}: {
  card: Card;
  edit: TaskEdit;
  dirty: boolean;
  bodyMissing: boolean;
  onWrite: (part: Partial<TaskEdit>) => void;
  onStop: () => void;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const api = useStore((s) => s.api)!;
  const [titleErr, setTitleErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleInputId = useId();
  const bodyInputId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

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
  }, [edit.body]);

  // somebody else changed what is being written over
  const overtaken =
    !bodyMissing &&
    ((edit.title !== edit.from.title && card.title !== edit.from.title) ||
      (edit.body !== edit.from.body && card.body !== edit.from.body));

  const saveEdit = async () => {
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
      onStop();
      return;
    }
    if (saving) return;
    setSaving(true);
    try {
      await api.updateCard(card.group_id, card.id, patch);
      onStop();
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- handles Ctrl+Enter submit and Esc cancel for controls inside the form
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
        } else if (e.key === "Escape" && !dirty) {
          e.preventDefault();
          e.stopPropagation();
          onStop();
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
            onWrite({ title: e.target.value });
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
        onChange={(e) => onWrite({ body: e.target.value })}
      />
      {overtaken && <p className="edit-overtaken">{t("overtaken")}</p>}
      <div className="task-editor-foot">
        <button type="button" className="btn ghost mini" disabled={saving} onClick={onStop}>
          {t("common:action.cancel")}
        </button>
        <button type="submit" className="btn primary mini" disabled={saving || !!titleErr}>
          {t("common:action.save")}
        </button>
      </div>
    </form>
  );
}
