// Group settings, inline at the bottom of the side panel.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { isRemote } from "../../lib/api";
import { channelName } from "../../lib/im";
import { actions, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
/** One stacked field for the side panel: label, control, hint. */
function PRow({ k, d, children }: { k: string; d?: string; children: ReactNode }) {
  return (
    <div className="pset-row">
      <div className="k">{k}</div>
      {children}
      {d && <div className="d">{d}</div>}
    </div>
  );
}

/** The group's settings, inline at the bottom of the side panel (saved as you change them). */
export function GroupSettings({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const api = useStore((s) => s.api)!;
  const group = useStore((s) => s.groups.find((g) => g.id === groupId));
  const channels = useStore((s) => s.im);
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
        actions.fail(String(e.message));
        return false;
      },
    );
  return (
    <div className="pset">
      <PRow k={t("settings.name")}>
        <Field
          value={group.name}
          onSave={(v) => {
            const name = v.trim();
            return name ? save({ name }) : Promise.resolve(false);
          }}
        />
      </PRow>
      <PRow k={t("settings.cwd")} d={remote ? t("settings.cwdRemote") : t("settings.cwdHint")}>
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
      </PRow>
      <PRow k={t("settings.chain")} d={t("settings.chainHint")}>
        <Field num value={String(group.chain_budget)} onSave={(v) => save({ chain_budget: Number(v) })} />
      </PRow>
      {!remote && (
        <PRow k={t("settings.im")} d={t("settings.imHint")}>
          <Select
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
        </PRow>
      )}
      {!remote && (
        <button
          className="btn btn--ghost pset-delete"
          onClick={async () => {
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
              actions.fail(String((e as Error).message));
            }
          }}
        >
          <Icon name="trash" size={14} />
          {t("settings.delete")}
        </button>
      )}
    </div>
  );
}
