// The title of a task's row, changed in place.
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { tip } from "../../ui/tooltip";

interface TaskRenameFormProps {
  draft: string;
  renameErr: string | null;
  saving: boolean;
  onDraftChange: (value: string) => void;
  onCommit: (e?: FormEvent) => void;
  onCancel: () => void;
}

export function TaskRenameForm({ draft, renameErr, saving, onDraftChange, onCommit, onCancel }: TaskRenameFormProps) {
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
