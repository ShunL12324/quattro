// New-group dialog (design/js/pages/settings.js new): the folder with its access note, the name, then
// the lead's engine, model and effort; labels in one column, the explanations behind their "?".
import type { KeyboardEvent } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { useDefaultEngine } from "../features/members/models";
import { type Setup, SetupFields } from "../features/members/setup";
import { errorText, inTauri } from "../lib/api";
import { focusComposer } from "../lib/focus";
import { actions, useStore } from "../lib/store";
import { Dialog } from "../ui/Dialog";
import { DialogFoot, Field, Help } from "../ui/Form";
/** The group's default name: the directory's last part (either separator, trailing ones ignored). */
const dirName = (dir: string) => dir.trim().split(/[\\/]/).filter(Boolean).pop() ?? "";

export function NewGroup({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(["app", "common"]);
  const api = useStore((s) => s.api)!;
  const [cwd, setCwd] = useState("");
  const [name, setName] = useState("");
  const [picked, setLead] = useState<Setup | null>(null);
  // until the boss picks, the lead runs on the first engine this machine can run
  const defaultEngine = useDefaultEngine();
  const lead = picked ?? { engine: defaultEngine, model: null, effort: null };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pick = async () => {
    if (!inTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true });
    if (typeof dir === "string") {
      setCwd(dir);
      setErr("");
      if (!name) setName(dirName(dir));
    }
  };
  const create = async () => {
    if (busy) return;
    if (!cwd.trim()) {
      setErr(t("newGroup.dir.required"));
      return;
    }
    setBusy(true);
    try {
      const g = await api.createGroup(name.trim() || dirName(cwd) || "group", cwd.trim(), {
        engine: lead.engine,
        model: lead.model ?? undefined,
        effort: lead.effort ?? undefined,
        // no role: the lead is named by the app, in its language
      });
      await actions.reload();
      actions.setView("chat");
      await actions.open(g.id);
      onClose();
      // the closing dialog hands focus back to its opener; the caret belongs in the new chat
      requestAnimationFrame(focusComposer);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      void create();
    }
  };
  return (
    <Dialog
      title={t("newGroup.title")}
      name="new"
      onClose={onClose}
      foot={
        <DialogFoot
          secondary={{ label: t("common:action.cancel"), onClick: onClose }}
          primary={{ label: t("newGroup.create"), onClick: () => void create(), disabled: !cwd.trim(), busy }}
        />
      }
    >
      <Field
        label={t("newGroup.dir.label")}
        htmlFor="new-dir"
        help={t("newGroup.dir.help")}
        note={t("newGroup.dir.access")}
        error={err || null}
      >
        <div className="input-row">
          <input
            id="new-dir"
            className="input input--mono"
            autoFocus
            required
            aria-invalid={err ? true : undefined}
            value={cwd}
            // i18n-ignore: an example path, the same in every language
            placeholder="~/projects/…"
            title={cwd || undefined}
            onChange={(e) => {
              setCwd(e.target.value);
              setErr("");
            }}
            onKeyDown={onEnter}
          />
          {inTauri && (
            <button type="button" className="btn" onClick={pick}>
              <Icon name="folder" size={16} />
              {t("newGroup.dir.pick")}
            </button>
          )}
        </div>
      </Field>
      <Field label={t("newGroup.name.label")} htmlFor="new-name">
        <input
          id="new-name"
          className="input"
          value={name}
          placeholder={dirName(cwd) || t("newGroup.name.placeholder")}
          onChange={(e) => {
            setName(e.target.value);
            setErr("");
          }}
          onKeyDown={onEnter}
        />
      </Field>
      <section className="block stack" aria-label={t("common:role.lead")}>
        {/* the group's heading sits in the label column (design/css/pages.css [data-dialog="new"]) */}
        <h3>
          <span className="line">
            {t("common:role.lead")}
            <Help label={t("common:role.lead")} text={t("newGroup.leadHint")} />
          </span>
        </h3>
        <SetupFields value={lead} onChange={setLead} />
      </section>
    </Dialog>
  );
}
