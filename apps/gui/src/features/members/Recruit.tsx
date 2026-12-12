// Add-member dialog (name validated like the daemon's valid_name).
import type { KeyboardEvent } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { errorText } from "../../lib/api";
import { useStore } from "../../lib/store";
import { Dialog } from "../../ui/Dialog";
import { Label } from "../../ui/Label";
import { useDefaultEngine } from "./models";
import { type Setup, SetupFields } from "./setup";
export function Recruit({ groupId, onClose }: { groupId: number; onClose: () => void }) {
  const { t } = useTranslation(["members", "common"]);
  const api = useStore((s) => s.api)!;
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [picked, setSetup] = useState<Setup | null>(null);
  // until the boss picks, the first engine this machine can run
  const defaultEngine = useDefaultEngine();
  const setup = picked ?? { engine: defaultEngine, model: null, effort: null };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // mirrors the daemon's valid_name: starts with a-z; a-z 0-9 - _; not a reserved name
  const nameOk = /^[a-z][a-z0-9_-]{0,23}$/.test(name) && !["boss", "system", "all"].includes(name);
  const add = async () => {
    if (!nameOk || busy) return;
    setBusy(true);
    try {
      await api.recruit(groupId, name, {
        engine: setup.engine,
        model: setup.model ?? undefined,
        effort: setup.effort ?? undefined,
        role: role.trim(),
      });
      onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      void add();
    }
  };
  return (
    <Dialog
      title={t("recruit.title")}
      onClose={onClose}
      foot={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            {t("common:action.cancel")}
          </button>
          <button className="btn btn--primary" disabled={!nameOk || busy} aria-busy={busy} onClick={add}>
            {t("recruit.add")}
          </button>
        </>
      }
    >
      <label className="field">
        <Label icon="person">{t("recruit.name")}</Label>
        <input
          className="input"
          maxLength={24}
          value={name}
          placeholder={t("recruit.namePlaceholder")}
          onChange={(e) => {
            setName(e.target.value.toLowerCase());
            setErr("");
          }}
          onKeyDown={onEnter}
        />
        {name && !nameOk ? (
          <span className="help help--err">
            {/^[a-z][a-z0-9_-]*$/.test(name) ? t("recruit.nameReserved") : t("recruit.nameRule")}
          </span>
        ) : (
          <span className="help">{t("recruit.nameHelp")}</span>
        )}
      </label>
      <label className="field">
        <Label icon="edit">{t("recruit.role")}</Label>
        <input
          className="input"
          value={role}
          placeholder={t("recruit.rolePlaceholder")}
          onChange={(e) => {
            setRole(e.target.value);
            setErr("");
          }}
          onKeyDown={onEnter}
        />
      </label>
      <SetupFields value={setup} onChange={setSetup} />
      {err && (
        <div className="err-msg" role="alert">
          {err}
        </div>
      )}
    </Dialog>
  );
}
