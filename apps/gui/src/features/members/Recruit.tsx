// Add-member dialog (design/js/pages/settings.js recruit): name with the portrait it will get, role,
// then engine · model · effort. The name is validated like the daemon's valid_name, in place.
import type { KeyboardEvent } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import { errorText } from "../../lib/api";
import { useStore } from "../../lib/store";
import { Dialog } from "../../ui/Dialog";
import { DialogFoot, Field } from "../../ui/Form";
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
  const nameErr =
    name && !nameOk ? (/^[a-z][a-z0-9_-]*$/.test(name) ? t("recruit.nameReserved") : t("recruit.nameRule")) : null;
  return (
    <Dialog
      title={t("recruit.title")}
      name="recruit"
      onClose={onClose}
      foot={
        <DialogFoot
          secondary={{ label: t("common:action.cancel"), onClick: onClose }}
          primary={{ label: t("recruit.add"), onClick: () => void add(), disabled: !nameOk, busy }}
        />
      }
    >
      <Field
        label={t("recruit.name")}
        htmlFor="recruit-name"
        help={t("recruit.nameHelp")}
        error={nameErr ?? (err || null)}
      >
        <div className="input-row">
          <Avatar seed={name || undefined} size="sm" />
          <input
            id="recruit-name"
            className="input"
            maxLength={24}
            value={name}
            aria-invalid={nameErr ? true : undefined}
            placeholder={t("recruit.namePlaceholder")}
            onChange={(e) => {
              setName(e.target.value.toLowerCase());
              setErr("");
            }}
            onKeyDown={onEnter}
          />
        </div>
      </Field>
      <Field label={t("recruit.role")} htmlFor="recruit-role">
        <input
          id="recruit-role"
          className="input"
          value={role}
          placeholder={t("recruit.rolePlaceholder")}
          onChange={(e) => {
            setRole(e.target.value);
            setErr("");
          }}
          onKeyDown={onEnter}
        />
      </Field>
      <SetupFields value={setup} onChange={setSetup} />
    </Dialog>
  );
}
