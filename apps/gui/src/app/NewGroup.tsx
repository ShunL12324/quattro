// New-group dialog (「银雕」 design-next/pages.js newGroupForm; no 群组目标 per lib:design-direction-silver):
// group emblem + name heading, working folder with picker and access note, then the lead's engine,
// model and reasoning effort.
import type { KeyboardEvent } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { GroupMark, Icon } from "../design";
import { useDefaultEngine } from "../features/members/models";
import { type Setup, SetupFields } from "../features/members/setup";
import { errorText, inTauri, isRemote } from "../lib/api";
import { focusComposer } from "../lib/focus";
import { actions, useStore } from "../lib/store";
import { Dialog } from "../ui/Dialog";
import { DialogFoot, Field, Help } from "../ui/Form";
import { tip } from "../ui/tooltip";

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

  // Preview the mark the created local group will receive (stable while typing, keyed by id).
  const nextGroupId = useStore((s) => {
    let max = 0;
    for (const g of s.groups) {
      if (!isRemote(g.id) && !g.draft && g.id > max) max = g.id;
    }
    return max + 1;
  });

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
      <div className="dialog-form">
        <div className="new-heading">
          <span className="group-emblem group-emblem--lg" aria-hidden="true">
            <GroupMark id={nextGroupId} />
          </span>
          <div className="fill">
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
          </div>
        </div>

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
              {...tip(cwd, { clipped: true })}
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

        <section className="block stack" aria-label={t("common:role.lead")}>
          <h3>
            <span className="line">
              {t("common:role.lead")}
              <Help label={t("common:role.lead")} text={t("newGroup.leadHint")} />
            </span>
          </h3>
          <SetupFields value={lead} onChange={setLead} />
        </section>
      </div>
    </Dialog>
  );
}
