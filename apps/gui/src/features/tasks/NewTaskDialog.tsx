// New task dialog (B3: POST /cards with title, body, assignee, optional parent and prerequisite).
import { useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import { useForms } from "../../design/helpers";
import { errorText } from "../../lib/api";
import { shownName } from "../../lib/format";
import { actions, EMPTY, useStore, useTeam } from "../../lib/store";
import { Dialog } from "../../ui/Dialog";
import { DialogFoot, Field } from "../../ui/Form";
import { useKept } from "../../ui/kept";
import { Select, type SelectItem } from "../../ui/Select";

function useNewTaskOptions(groupId: number, parent: string) {
  const { t } = useTranslation("tasks");
  const members = useTeam(groupId);
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY);
  const forms = useForms(members);

  const memberItems = useMemo<SelectItem[]>(
    () => [
      { id: "", label: t("unassigned") },
      ...members.map((m) => ({
        id: m.name,
        label: shownName(m.name),
        desc: m.title || undefined,
        icon: <Avatar form={forms[m.name]} seed={`${groupId}:${m.name}`} size="sm" />,
      })),
    ],
    [members, forms, groupId, t],
  );

  // One level of subtasks only: only top-level cards can be parents.
  const parentItems = useMemo<SelectItem[]>(
    () => [
      { id: "", label: t("parentNone") },
      ...cards
        .filter((c) => !c.parent && c.status !== "done")
        .map((c) => ({ id: String(c.id), label: `#${c.id} ${c.title}` })),
    ],
    [cards, t],
  );

  const afterItems = useMemo<SelectItem[]>(
    () => [
      { id: "", label: t("afterNone") },
      ...cards
        .filter((c) => c.status !== "done" && String(c.id) !== parent)
        .map((c) => ({ id: String(c.id), label: `#${c.id} ${c.title}` })),
    ],
    [cards, parent, t],
  );

  return { memberItems, parentItems, afterItems };
}

export function NewTaskDialog({
  groupId,
  defaultParent = null,
  onClose,
}: {
  groupId: number;
  defaultParent?: number | null;
  onClose: () => void;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const api = useStore((s) => s.api)!;
  const titleId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyId = useId();

  const empty = { title: "", body: "", assignee: "", parent: defaultParent ? String(defaultParent) : "", after: "" };
  const [form, setForm] = useKept(`new-card:${groupId}:${defaultParent ?? ""}`, empty);
  const { title, body, assignee, parent, after } = form;
  const write = (part: Partial<typeof form>) => setForm({ ...form, ...part }, true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const { memberItems, parentItems, afterItems } = useNewTaskOptions(groupId, parent);

  const submit = async () => {
    const trimmed = title.trim();
    if (!trimmed) {
      setError(t("titleRequired"));
      titleRef.current?.focus();
      return;
    }
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await api.createCard(groupId, {
        title: trimmed,
        body: body.trim() || undefined,
        assignee: assignee || undefined,
        parent: parent ? Number(parent) : undefined,
        after: after ? [Number(after)] : undefined,
      });
      actions.setStageOpen("todo", true);
      setForm(empty, false);
      onClose();
      if (!created.parent) actions.openCard(created.id);
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      name="new-task"
      title={defaultParent ? t("newSubtask") : t("newTask")}
      onClose={onClose}
      foot={
        <DialogFoot
          secondary={{ label: t("common:action.cancel"), onClick: () => (setForm(empty, false), onClose()) }}
          primary={{ label: t("addTask"), onClick: () => void submit(), disabled: !!error, busy: saving }}
        />
      }
    >
      <Field label={t("titleLabel")} htmlFor={titleId} error={error}>
        <input
          ref={titleRef}
          id={titleId}
          className="input"
          value={title}
          maxLength={120}
          placeholder={t("titlePlaceholder")}
          aria-invalid={error ? "true" : undefined}
          onChange={(e) => {
            write({ title: e.target.value });
            if (error && e.target.value.trim()) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
        />
      </Field>
      <Field label={t("bodyLabel")} htmlFor={bodyId}>
        <textarea
          id={bodyId}
          className="input"
          rows={3}
          value={body}
          placeholder={t("bodyPlaceholder")}
          onChange={(e) => write({ body: e.target.value })}
        />
      </Field>
      <Field label={t("assigneeLabel")}>
        <Select
          items={memberItems}
          value={assignee}
          onChange={(v) => write({ assignee: v })}
          label={t("assigneeLabel")}
        />
      </Field>
      {parentItems.length > 1 && (
        <Field label={t("parentLabel")}>
          <Select
            items={parentItems}
            value={parent}
            onChange={(v) => write(v && v === after ? { parent: v, after: "" } : { parent: v })}
            label={t("parentLabel")}
          />
        </Field>
      )}
      {afterItems.length > 1 && (
        <Field label={t("afterLabel")}>
          <Select items={afterItems} value={after} onChange={(v) => write({ after: v })} label={t("afterLabel")} />
        </Field>
      )}
    </Dialog>
  );
}
