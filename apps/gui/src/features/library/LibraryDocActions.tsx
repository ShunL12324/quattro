// Dialog for moving, renaming, or deleting a knowledge document.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText } from "../../lib/api";
import { actions, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { Dialog } from "../../ui/Dialog";
import { DialogFoot } from "../../ui/Form";

/** 资料操作: moving or renaming a document (its path, saved on its own), then deleting it (confirmed). */
export function More({
  groupId,
  name,
  onClose,
  onRemoved,
  onMoved,
}: {
  groupId: number;
  name: string;
  onClose: () => void;
  onRemoved: () => void;
  onMoved: (to: string) => void;
}) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  const [path, setPath] = useState(name);
  const [busy, setBusy] = useState(false);
  // a new name without an extension keeps the document's own
  const ext = /\.[^./]+$/.exec(name)?.[0] ?? "";
  const clean = path.trim().replace(/^\/+|\/+$/g, "");
  const to = clean && !/\.[^./]+$/.test(clean.split("/").pop()!) ? clean + ext : clean;
  const move = async () => {
    if (!to || to === name || busy) return;
    setBusy(true);
    try {
      await api.libraryBatch(groupId, { ops: [{ op: "move", from: name, to }] });
      onMoved(to);
    } catch (e) {
      // the typed path stays, so a taken name can be changed and saved again
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (
      !(await confirmAction({
        title: t("removeTitle", { name }),
        body: t("removeBody"),
        action: t("common:action.delete"),
        danger: true,
      }))
    )
      return;
    try {
      await api.libraryRemove(groupId, name);
      onRemoved();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  return (
    <Dialog
      title={t("moreTitle")}
      name="doc-actions"
      onClose={onClose}
      footStart={
        <button type="button" className="btn destructive" onClick={() => void remove()}>
          <Icon name="trash" />
          {t("remove")}
        </button>
      }
      foot={
        <DialogFoot
          secondary={{ label: t("common:action.cancel"), onClick: onClose }}
          primary={{ label: t("save"), onClick: () => void move(), disabled: !to || to === name, busy }}
        />
      }
    >
      <label className="field">
        <span className="lbl">{t("moveOrRename")}</span>
        <input
          className="input input--mono"
          value={path}
          spellCheck={false}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) =>
            e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && void move()
          }
        />
      </label>
    </Dialog>
  );
}
