// Group settings, the side panel's 群设置 tab, drawn like design/js/pages/detail.js group: text
// fields stacked under their labels, short controls on the right of a .row-setting row.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Row } from "../../app/SettingsRow";
import { Icon } from "../../design";
import { isRemote } from "../../lib/api";
import { channelName } from "../../lib/im";
import { actions, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
/** A text field stacked under its label, its hint below (design: label.stack). */
function PRow({ k, d, children }: { k: string; d?: string; children: ReactNode }) {
  return (
    <div className="pset-row">
      <span className="aset-row-title">{k}</span>
      {children}
      {d && <small className="aset-row-help">{d}</small>}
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
      <Row title={t("settings.chain")} help={t("settings.chainHint")}>
        <Field num value={String(group.chain_budget)} onSave={(v) => save({ chain_budget: Number(v) })} />
      </Row>
      {!remote && (
        <Row title={t("settings.im")} help={t("settings.imHint")}>
          <div className="aset-select">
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
          </div>
        </Row>
      )}
      {!remote && (
        <button
          className="btn btn--ghost btn--danger pset-delete"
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
