// Group settings, the side panel's 群设置 tab (design/js/pages/detail.js groupSettings): the name, the
// working folder, the chain budget and the IM channel, each a label with its field below; what a
// setting does is behind its "?", a wrong value is said beside the field, and deleting the group is
// in the tab's actions menu. Everything shares one left edge.
import type { ReactNode } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { errorText, isRemote } from "../../lib/api";
import { channelName } from "../../lib/im";
import { actions, useStore } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { Help } from "../../ui/Form";
import { Select } from "../../ui/Select";

/** A setting: its label (and "?"), the field, then what is wrong with it or a note (design .field). */
function Setting({
  label,
  help,
  note,
  error,
  children,
}: {
  label: string;
  help?: string;
  note?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <span className="lbl line">
        {label}
        {help && <Help label={label} text={help} />}
      </span>
      {children}
      {error ? (
        <small className="field-error" role="alert">
          {error}
        </small>
      ) : (
        note && <small className="help">{note}</small>
      )}
    </div>
  );
}

/** The group's settings, inline in the side panel (saved as you change them). */
export function GroupSettings({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const api = useStore((s) => s.api)!;
  const group = useStore((s) => s.groups.find((g) => g.id === groupId));
  const channels = useStore((s) => s.im);
  const [budgetError, setBudgetError] = useState<string | null>(null);
  if (!group) return null;
  // a paired computer's group: its folder, IM channel and deleting it stay with that computer
  const remote = isRemote(groupId);
  const save = (p: Parameters<typeof api.updateGroup>[1]) =>
    api.updateGroup(groupId, p).then(
      async () => {
        await actions.reload();
        return true;
      },
      (e) => {
        actions.fail(errorText(e));
        return false;
      },
    );
  const remove = async () => {
    if (
      !(await confirmAction({
        title: t("settings.deleteTitle", { name: group.name }),
        body: t("settings.deleteBody"),
        action: t("common:action.delete"),
        danger: true,
      }))
    )
      return;
    try {
      await api.deleteGroup(groupId);
      await actions.reload();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  return (
    <div className="stack group-fields">
      <Setting label={t("settings.name")}>
        <Field
          value={group.name}
          onSave={(v) => {
            const name = v.trim();
            return name ? save({ name }) : Promise.resolve(false);
          }}
        />
      </Setting>
      <Setting
        label={t("settings.cwd")}
        help={t("settings.cwdHint")}
        note={remote ? t("settings.cwdRemote") : undefined}
      >
        {remote ? (
          <div className="pset-static mono">{group.cwd}</div>
        ) : (
          <Field
            mono
            value={group.cwd}
            onSave={(v) => {
              const cwd = v.trim();
              return cwd ? save({ cwd }) : Promise.resolve(false);
            }}
          />
        )}
      </Setting>
      <Setting label={t("settings.chain")} help={t("settings.chainHint")} error={budgetError}>
        <Field
          num
          value={String(group.chain_budget)}
          validate={(v) => (/^\d+$/.test(v.trim()) ? null : t("settings.chainInvalid"))}
          onError={setBudgetError}
          onSave={(v) => save({ chain_budget: Number(v) })}
        />
      </Setting>
      {!remote && (
        <Setting label={t("settings.im")} help={t("settings.imHint")}>
          <Select
            label={t("settings.im")}
            value={group.im_channel ?? ""}
            onChange={(v) => void save({ im_channel: v || null })}
            items={[
              { id: "", label: t("settings.imNone") },
              ...channels.map((c) => ({
                id: c.id,
                label: channelName(c.id),
                tag: c.logged_in && !c.stale ? undefined : t("settings.imLoggedOut"),
              })),
            ]}
          />
        </Setting>
      )}
      {!remote && (
        <div className="line pset-end">
          <span className="fill" />
          <Actions
            label={t("settings.actions")}
            items={[
              {
                id: "delete",
                label: t("settings.deleteShort"),
                icon: "trash",
                key: "D",
                destructive: true,
                onSelect: () => void remove(),
              },
            ]}
          />
        </div>
      )}
    </div>
  );
}
